/** Titan Zero Front Desk (WordPress plugin) connection routes. See docs/FRONT_DESK_CONNECTION.md.
 *
 * Plugin-facing (no user session; each is guarded by its own contract):
 *   POST /api/tzfd/pair    central-pairing/1: single-use code in, signed eight-field pairing out.
 *   POST /api/tzfd/v1/ai   tzfd-ai/1: HMAC-signed request in, HMAC-signed answer out.
 *   GET  /api/tzfd/entitlements  tzfd-entitlements/1: bearer site secret and single-use nonce in, plan level out.
 * Company admin (signed in, admin role, company from the verified token):
 *   GET    /api/front-desk/connections                  list this company's connected sites (no secrets)
 *   POST   /api/front-desk/connections                  new connection: site secret and pairing code, shown once
 *   POST   /api/front-desk/connections/:id/pairing-code new single-use pairing code for that connection
 *   DELETE /api/front-desk/connections/:id              disconnect the site (its requests are refused at once)
 *   GET    /api/front-desk/ai-usage                     this month's Free AI model spend per site and for the company
 *
 * Platform admin (billing.plans permission), so a company cannot raise its own plan:
 *   GET    /api/admin/front-desk/plans/:companyId       that company's Front Desk plan level (free when unset)
 *   PUT    /api/admin/front-desk/plans/:companyId       set it: {"plan_level":"free"|"assistant"|"agent_team"}
 *
 * Free AI spending cap (Front Desk #542): docs/FRONT_DESK_FREE_AI_BUDGET.md. Settings TZFD_FREE_AI_*, TZFD_AI_*.
 */
import type { Express, Request, RequestHandler, Response } from "express";
import { db, pool } from "../../db";
import { registerBookingCatalogueRoute } from "../../infrastructure/front-desk/booking-catalogue.ts";
import { registerSignedFrontDeskBookingRoute } from "../../infrastructure/front-desk/booking-transaction.ts";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { requireCompanyScope, getCompanyScope } from "../../middleware/company-scope.ts";
import { apiRateLimiter, createRateLimiter } from "../../middleware/rateLimiter";
import { decryptCredentialValue, encryptCredentialValue } from "../../utils/credential-crypto";
import { createFrontDeskService } from "../../infrastructure/front-desk/service.ts";
import { createFrontDeskPluginHandlers } from "./front-desk-plugin-handlers.ts";
import { createPostgresFrontDeskPlanStore, createPostgresFrontDeskStore, type PgPool, type PgQuery } from "../../infrastructure/front-desk/store-pg.ts";
import { checkAdminOrTeamMember, requireAdminPermission, type AdminRequest } from "../../middleware/admin-auth";
import { withTenant, type TenantPool } from "../../infrastructure/database/tenant-context.ts";
import { createOpenAiFrontDeskModel } from "../../infrastructure/front-desk/openai-model.ts";
import { createFreeAiMeter, formatAud, monthPeriod, readFreeAiConfig } from "../../infrastructure/front-desk/free-ai-budget.ts";
import { createPostgresFreeAiBudgetStore } from "../../infrastructure/front-desk/budget-store-pg.ts";
import { logger } from "../../utils/logger";
import { customerAccess } from "./customer-access.ts";
import { createPluginCommercialEntitlement } from "../../infrastructure/front-desk/plugin-commercial-entitlement.ts";
import { siteLimitFor } from "../../infrastructure/front-desk/site-limit.ts";
import { createPlanDetailsReader, managedCeilingsFromEnv } from "../../infrastructure/front-desk/plan-details.ts";
import { createCommercialEntitlementReader } from "../../workforce/runtime/commercial-entitlement.ts";
import { createPaidSiteGrantStore, readGrantInput } from "../../infrastructure/front-desk/paid-grant-store.ts";
import { registerBookingSiteGrantRoutes } from "./front-desk-booking-grant-routes.ts";
import { createSiteActivationSnapshotReader, createSiteActivationStatusService } from "../../infrastructure/front-desk/site-activation-status.ts";
import { registerSiteActivationStatusRoute } from "./front-desk-site-activation-routes.ts";
import { createPaidFrontDeskDispatch } from "../../infrastructure/front-desk/paid-dispatch.ts";
import { createPgRoster } from "../../workforce/pg-roster.ts";

export const TZFD_PAIR_PATH = "/api/tzfd/pair";
export const TZFD_AI_PATH = "/api/tzfd/v1/ai";
export const TZFD_ENTITLEMENTS_PATH = "/api/tzfd/entitlements";
export const FRONT_DESK_PLANS_PATH = "/api/admin/front-desk/plans";
export const FRONT_DESK_CONNECTIONS_PATH = "/api/front-desk/connections";
export const FRONT_DESK_AI_USAGE_PATH = "/api/front-desk/ai-usage";
// Titan Zero's only app host (#477). The plugin's exact-host allowlist accepts it (plugin main
// TZSEM_AI_Pairing::feature_hosts()). TZFD_FEATURE_ENDPOINT and TZFD_PAIRING_ENDPOINT still override it.
export const DEFAULT_FEATURE_ENDPOINT = "https://titanzero.pro/api/tzfd/v1/ai";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE_REQUESTS_PER_MINUTE = 60;

function httpsUrl(value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && !u.username && !u.password && !u.port) return u.href;
  } catch {
    // fall through
  }
  logger.warn("Front Desk: endpoint setting is not a plain https URL; using the default", undefined, "FrontDesk");
  return fallback;
}

/** A small per-site budget, in memory. The plugin also keeps its own monthly allowance. */
function createSiteBudget(clock: () => number = Date.now) {
  const windows = new Map<string, { start: number; count: number }>();
  return (siteId: string): boolean => {
    const now = clock();
    const w = windows.get(siteId);
    if (!w || now - w.start >= 60_000) {
      if (windows.size > 10_000) windows.clear();
      windows.set(siteId, { start: now, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= SITE_REQUESTS_PER_MINUTE;
  };
}

export function registerFrontDeskRoutes(app: Express): void {
  const featureEndpoint = httpsUrl(process.env.TZFD_FEATURE_ENDPOINT, DEFAULT_FEATURE_ENDPOINT);
  const pairingEndpoint = httpsUrl(process.env.TZFD_PAIRING_ENDPOINT, new URL(TZFD_PAIR_PATH, featureEndpoint).href);
  const freeAiConfig = readFreeAiConfig();
  for (const warning of freeAiConfig.warnings) logger.warn(`Front Desk Free AI: ${warning}`, undefined, "FrontDesk");
  const budgetStore = createPostgresFreeAiBudgetStore({
    pool: pool as unknown as PgPool,
    inTenant: (companyId, fn) => withTenant(pool as unknown as TenantPool, companyId, fn),
  });
  const meter = createFreeAiMeter({
    store: budgetStore,
    config: freeAiConfig,
    onWarning: (message, detail) => logger.warn(`Front Desk Free AI: ${message}`, detail, "FrontDesk"),
  });
  const paidGrants = createPaidSiteGrantStore((companyId, fn) => withTenant(pool as unknown as TenantPool, companyId, fn));
  const service = createFrontDeskService({
    // Admin queries run in the company's tenant (row-level security); pairing and AI lookups use the owner pool.
    store: createPostgresFrontDeskStore({
      pool: pool as unknown as PgPool,
      inTenant: (companyId, fn) => withTenant(pool as unknown as TenantPool, companyId, fn),
    }),
    // Plan levels are owner-pool only: the plan check runs before any user session, and only platform admins set them.
    plans: createPostgresFrontDeskPlanStore({ pool: pool as unknown as PgQuery }),
    // Site secrets use the same key as other stored credentials (CREDENTIAL_ENCRYPTION_KEY). Missing key: 503.
    crypto: { encrypt: (plain) => encryptCredentialValue(plain), decrypt: (stored) => decryptCredentialValue(stored) },
    // Paid plugin commands must also hold a current native subscription. A projection alone cannot spend.
    paidAccess: createPluginCommercialEntitlement(pool as unknown as TenantPool),
    // How AI is paid, renewal, add-ons and this month's usage, for a paid site's "Your plan" (#1014).
    planDetails: createPlanDetailsReader({
      owner: { query: async (sql, values) => ({ rows: (await pool.query(sql, [...values])).rows }) },
      inTenant: (companyId, fn) => withTenant(pool as unknown as TenantPool, companyId, fn, { appRole: "desk_app" }),
      managedCeilings: managedCeilingsFromEnv(process.env),
    }),
    paidGrantRevision: paidGrants.allowedGeneration,
    paidDispatch: createPaidFrontDeskDispatch((companyId, runtime) =>
      withTenant(pool as unknown as TenantPool, companyId, async (client) =>
        createPgRoster({catalogue:runtime.catalogue,db:{query:async (sql,values)=>{
          const result=await client.query<Record<string,unknown>>(sql,[...values]);
          return {rows:result.rows,rowCount:result.rows.length};
        }}}).listAgents(companyId)
      )),
    model: createOpenAiFrontDeskModel(),
    meter,
    featureEndpoint,
    allowRequest: createSiteBudget(),
  });

  const pairLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 20, keyGenerator: (req) => `tzfd-pair:${req.ip}` });
  const aiLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 600, keyGenerator: (req) => `tzfd-ai:${req.ip}` });
  // The plugin checks hourly; this leaves room for Check plan now and many sites behind one address.
  const plansLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 120, keyGenerator: (req) => `tzfd-plan:${req.ip}` });

  registerSignedFrontDeskBookingRoute(app, {
    db, decrypt: decryptCredentialValue, rateLimiter: aiLimiter,
  });

  registerBookingCatalogueRoute(app,{db,decrypt:decryptCredentialValue,rateLimiter:aiLimiter});

  // Plugin-facing: no user session. Each handler passes the exact bytes to the service, which checks the
  // site HMAC or bearer secret, timestamp, single-use nonce and live binding (front-desk-plugin-handlers.ts).
  const plugin = createFrontDeskPluginHandlers(service, (message, error) => logger.error(message, error, "FrontDesk"));
  app.post(TZFD_PAIR_PATH, pairLimiter, plugin.pair);
  app.post(TZFD_AI_PATH, aiLimiter, plugin.ai);
  app.get(TZFD_ENTITLEMENTS_PATH, plansLimiter, plugin.entitlements);
  registerSiteActivationStatusRoute(app,{
    enabled:process.env.TZFD_SITE_ACTIVATION_STATUS_ENABLED === "true",
    rateLimiter:plansLimiter,
    service:createSiteActivationStatusService({
      store:createPostgresFrontDeskStore({pool:pool as unknown as PgPool,inTenant:(companyId,fn)=>withTenant(pool as unknown as TenantPool,companyId,fn)}),
      crypto:{decrypt:decryptCredentialValue},readSnapshot:createSiteActivationSnapshotReader(pool as unknown as TenantPool),
    }),
  });

  app.get(`${FRONT_DESK_PLANS_PATH}/:companyId`, checkAdminOrTeamMember, requireAdminPermission("billing", "plans", "read"), apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.companyId)) return res.status(404).json({ error: "not_found" });
      const level = await service.getPlanLevel(req.params.companyId);
      if (level === null) return res.status(503).json({ error: "unavailable" });
      res.setHeader("Cache-Control", "no-store");
      res.json({ companyId: req.params.companyId, plan_level: level });
    } catch (error) {
      logger.error("Front Desk: read plan level failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  app.put(`${FRONT_DESK_PLANS_PATH}/:companyId`, checkAdminOrTeamMember, requireAdminPermission("billing", "plans", "update"), apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.companyId)) return res.status(404).json({ error: "not_found" });
      const ok = await service.setPlanLevel(req.params.companyId, req.body?.plan_level, String((req as AdminRequest).userId ?? ""));
      if (!ok) return res.status(400).json({ error: "invalid_plan_level" });
      logger.info(`Front Desk plan level set for company ${req.params.companyId}`, undefined, "FrontDesk");
      res.json({ companyId: req.params.companyId, plan_level: req.body.plan_level });
    } catch (error) {
      logger.error("Front Desk: set plan level failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  // Site credentials are company-owned: require current owner/admin membership, not a JWT platform role.
  const requireAdmin = customerAccess(pool, true) as unknown as RequestHandler;
  // Any live company-bound Titan Zero plan, app- or plugin-bought, sets the site limit. Read-only; fails closed to Free.
  const commercialGrants = createCommercialEntitlementReader({
    db: { query: async (sql, values) => ({ rows: (await pool.query(sql, [...values])).rows }) },
  });
  const companyScope = requireCompanyScope();

  app.get(FRONT_DESK_CONNECTIONS_PATH, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json({ connections: await service.listConnections(getCompanyScope(req)), pairingEndpoint, featureEndpoint });
    } catch (error) {
      logger.error("Front Desk: list connections failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  app.post(FRONT_DESK_CONNECTIONS_PATH, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = getCompanyScope(req);
      // The plan's connected-site limit (#707): 3 on Assistant, 10 on Agent Teams, 1 before a plan is bought.
      const limit = siteLimitFor(await commercialGrants.resolve(companyId));
      const created = await service.createConnection(companyId, String((req as AuthRequest).userId ?? ""), req.body?.label, limit);
      res.setHeader("Cache-Control", "no-store");
      if (created.limitReached) return res.status(409).json({ error: "site_limit", limit: created.limit });
      res.status(201).json({
        ...created,
        pairingEndpoint,
        featureEndpoint,
        // For the site's wp-config.php. The names are the ones the plugin reads (TZSEM_AI_Pairing). The secret is shown
        // here once and cannot be read back later.
        wpConfig: [
          `define( 'TZSEM_CENTRAL_SITE_SECRET', '${created.siteSecret}' );`,
          `define( 'TZSEM_AI_PAIRING_ENDPOINT', '${pairingEndpoint}' );`,
        ].join("\n"),
      });
    } catch (error) {
      logger.error("Front Desk: create connection failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  app.get(FRONT_DESK_AI_USAGE_PATH, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = getCompanyScope(req);
      const period = monthPeriod(Date.now());
      const rows = await budgetStore.ledger(period, companyId);
      const company = rows.find((r) => r.scope === "company");
      res.setHeader("Cache-Control", "no-store");
      res.json({
        period,
        timeZone: "Australia/Melbourne",
        // Model spend only. Hosting, storage, monitoring and support are not in these figures.
        costKind: "model_tokens",
        freeAiEnabled: freeAiConfig.enabled,
        siteCap: formatAud(freeAiConfig.siteCapMicro),
        companyCap: formatAud(freeAiConfig.companyCapMicro),
        siteRequestsPerMonth: freeAiConfig.siteRequestsPerMonth,
        company: { spent: formatAud(company?.spentMicro ?? 0), reserved: formatAud(company?.reservedMicro ?? 0) },
        sites: rows.filter((r) => r.scope === "site").map((r) => ({
          siteId: r.scopeId, spent: formatAud(r.spentMicro), reserved: formatAud(r.reservedMicro), requests: r.requests,
        })),
      });
    } catch (error) {
      logger.error("Front Desk: AI usage read failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  registerBookingSiteGrantRoutes(app,{pool:pool as unknown as TenantPool,authenticate:authenticateToken as RequestHandler,companyScope,requireAdmin});

  // Grant control belongs to the current native company owner/admin, not the WordPress credential.
  app.get(`${FRONT_DESK_CONNECTIONS_PATH}/:id/paid-grant`, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
      const actor=(req as AuthRequest).userId;
      if(typeof actor!=="string"||!actor||(req as AuthRequest).user?.id!==actor)return res.status(403).json({error:"forbidden"});
      const companyId=getCompanyScope(req);
      const grant = await paidGrants.get(companyId, req.params.id, actor);
      if (!grant) return res.status(404).json({ error: "not_found" });
      res.setHeader("Cache-Control", "no-store");
      res.json({ grant, companyId, actorId:actor, connectionId:req.params.id });
    } catch(error) { const code=(error as {code?:unknown}|null)?.code;res.status(code==="42501"?403:503).json({ error: code==="42501"?"forbidden":"unavailable" }); }
  });

  app.put(`${FRONT_DESK_CONNECTIONS_PATH}/:id/paid-grant`, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
      const grant = readGrantInput(req.body);
      if (!grant) return res.status(400).json({ error: "invalid_grant" });
      const actor = (req as AuthRequest).userId;
      if (typeof actor !== "string" || !actor || (req as AuthRequest).user?.id!==actor) return res.status(403).json({ error: "forbidden" });
      const companyId=getCompanyScope(req);
      const saved = await paidGrants.set(companyId, req.params.id, actor, grant);
      if (!saved) return res.status(409).json({ error: "grant_changed" });
      res.setHeader("Cache-Control", "no-store");
      res.json({ grant: saved, companyId, actorId:actor, connectionId:req.params.id });
    } catch(error) { const code=(error as {code?:unknown}|null)?.code;res.status(code==="42501"?403:503).json({ error: code==="42501"?"forbidden":"unavailable" }); }
  });

  app.post(`${FRONT_DESK_CONNECTIONS_PATH}/:id/pairing-code`, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
      const code = await service.newPairingCode(getCompanyScope(req), req.params.id);
      if (!code) return res.status(404).json({ error: "not_found" });
      res.setHeader("Cache-Control", "no-store");
      res.json(code);
    } catch (error) {
      logger.error("Front Desk: new pairing code failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });

  app.delete(`${FRONT_DESK_CONNECTIONS_PATH}/:id`, authenticateToken, companyScope, requireAdmin, apiRateLimiter, async (req: Request, res: Response) => {
    try {
      if (!ID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
      const ok = await service.revokeConnection(getCompanyScope(req), req.params.id);
      if (!ok) return res.status(404).json({ error: "not_found" });
      res.json({ revoked: true });
    } catch (error) {
      logger.error("Front Desk: revoke connection failed", error, "FrontDesk");
      res.status(503).json({ error: "unavailable" });
    }
  });
}
