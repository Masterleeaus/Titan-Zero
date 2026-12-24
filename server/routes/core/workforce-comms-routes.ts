import type { Express, RequestHandler } from "express";
import { authenticateToken, requireRole, type AuthRequest } from "../../middleware/auth";
import { workforceHealthHandler } from "../../workforce/runtime/health.ts";
import { agentRunsFromRecords, createWorkforceAdminRouter, workforceControls } from "../../workforce/runtime/workforce-admin-routes.ts";
import { createPgRoster } from "../../workforce/pg-roster.ts";
import { createTaskBoardRouter } from "../../workforce/runtime/task-board-routes.ts";
import { createPgRunStore, type SqlExecutor } from "../../workforce/runtime/pg-store.ts";
import { createCompanyControlsRouter } from "../../workforce/runtime/company-controls-routes.ts";
import { loadCatalogueAtStartup, getActiveCatalogue } from "../../workforce/catalogue/startup.ts";
import { createWorkforceRosterRouter } from "../../routes/workforce-roster-routes.ts";
import { loadAgentDetail } from "../../workforce/runtime/agent-detail.ts";
import { getRole } from "../../workforce/catalogue/loader.ts";
import { createDeadLetterRouter } from "../../routes/dead-letter-routes.ts";
import { createCampaignRouterForProduction, createDrizzleCampaignStore, type ApprovalPort, type SendTransport } from "../../modules/campaigns/index.ts";
import { createCompanySettingsStore } from "../../modules/settings/company-settings.ts";
import { pool } from "../../db";
import { withTenant, type TenantPool } from "../../infrastructure/database/tenant-context";
import { customerCountDefinition, readCustomerCount } from "../../intelligence/assistant-customer-read.ts";
import { businessCountDefinition, readBusinessCount, BUSINESS_COUNT_TOOLS } from "../../intelligence/assistant-business-read.ts";
import { registerAssistantReadRoutes } from "./assistant-read-routes.ts";
import { getMountedAcademyContent } from "../../workforce/courses/store/academy-content-service.ts";
import { registerAttendanceRoutes } from "./attendance-routes.ts";
import {COMPLETION_SWEEP_JOB_ID,completionRollout} from "../../workforce/smart-tasks/completion-sweep.ts";
import { registerOverdueSettingsRoutes } from "./overdue-settings-routes.ts";
import { registerSmartTaskObservabilityRoutes } from "./smart-task-observability-routes.ts";
import { registerCompanyAiBudgetRoutes } from "./company-ai-budget-routes.ts";
import { registerTeamMorningBriefRoutes } from "./team-morning-brief-routes.ts";
import { registerCompanyByokKeyRoutes } from "./company-byok-key-routes.ts";
import { createOverdueRollout, createOverdueTimezoneResolver } from "../../workforce/smart-tasks/overdue-rollout.ts";
import { OVERDUE_SWEEP_JOB_ID } from "../../workforce/smart-tasks/overdue-sweep.ts";
import { QUOTE_REVIEW_SPEC } from "../../workforce/smart-tasks/review-task-spec.ts";
import { createDurableSuppressionList } from "../../modules/comms/suppression.ts";
import { createPostgresSuppressionPersistence } from "../../modules/comms/suppression-postgres.ts";
import { logAuditEvent } from "../../services/audit-log";
import { deskModeMiddleware } from "../../modules/desk-modes/index.ts";
import { featureEnabled } from "../../lib/feature-flags";
import { requireCompanyScope } from "../../middleware/company-scope";
import { customerAccess } from "./customer-access.ts";
import {createNativeCockpitReader} from "./native-cockpit-read.ts";
import { createCockpitRouter, DEFAULT_MODE_CONFIG } from "../../routes/cockpit-routes";
import type { CommsAuditSink } from "./shared";
import { logger } from "../../utils/logger";
import { registerVerifiedCommsRoutes } from "./verified-marketing-routes.ts";

export async function registerWorkforceCommsRoutes(app: Express, deps: { commsAudit: CommsAuditSink }): Promise<void> {
  const { commsAudit } = deps;
  registerAttendanceRoutes(app, { pool, authenticate: authenticateToken as RequestHandler });
  registerCompanyAiBudgetRoutes(app, { pool, authenticate: authenticateToken as RequestHandler });
  registerCompanyByokKeyRoutes(app, { pool, authenticate: authenticateToken as RequestHandler });

  await loadCatalogueAtStartup();
  const overdueRollout = createOverdueRollout();
  const quoteRollout = createOverdueRollout(process.env, QUOTE_REVIEW_SPEC);
  const companyDb: SqlExecutor = {
    async query(text, values) {
      const result = await pool.query<Record<string, unknown>>(text, [...values]);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
  const teamCatalogue = getActiveCatalogue();
  const teamRoster = teamCatalogue ? createPgRoster({ db:companyDb, catalogue:teamCatalogue }) : undefined;
  const workforce = await (await import("../../workforce/runtime/startup.ts")).startWorkforceRuntime({
    ...(getMountedAcademyContent() ? { courseKnowledgeSearch: getMountedAcademyContent()!.knowledgeSearch } : {}),
    overdueSweep: { pool, companyDb, ...overdueRollout },
    quoteSweep: { pool, companyDb, ...quoteRollout },
    ...(teamRoster?{teamMorningBrief:{pool,companyDb,enabled:()=>process.env.WORKFORCE_TEAM_MORNING_BRIEF==='on',listAgents:(co:string)=>teamRoster.listAgents(co)}}:{}),
  });
  registerTeamMorningBriefRoutes(app,{pool,authenticate:authenticateToken as RequestHandler,available:()=>workforce.jobs.includes('team-morning-brief-sweep')&&process.env.WORKFORCE_TEAM_MORNING_BRIEF==='on'});
  const quoteMounted = () => workforce.jobs.includes(QUOTE_REVIEW_SPEC.sweepJobId);
  registerOverdueSettingsRoutes(app, {
    completionAvailable:companyId=>workforce.jobs.includes(COMPLETION_SWEEP_JOB_ID)&&completionRollout().includes(companyId),
    pool, authenticate: authenticateToken as RequestHandler,
    enabled: () => workforce.jobs.includes(OVERDUE_SWEEP_JOB_ID) && overdueRollout.enabled(),
    authorize: async input => workforce.jobs.includes(OVERDUE_SWEEP_JOB_ID) && await overdueRollout.authorize(input),
    timezone: createOverdueTimezoneResolver(pool),
    quote: {
      enabled: () => quoteMounted() && quoteRollout.enabled(),
      authorize: async input => quoteMounted() && await quoteRollout.authorize(input),
    },
  });
  registerSmartTaskObservabilityRoutes(app, {
    pool, authenticate: authenticateToken as RequestHandler,
    authorize: async input => workforce.jobs.includes(OVERDUE_SWEEP_JOB_ID) && await overdueRollout.authorize(input),
    timezone: createOverdueTimezoneResolver(pool),
  });
  const assistantRegistry = workforce.runtime?.registry ?? null;
  if (assistantRegistry) {
    assistantRegistry.register(customerCountDefinition((companyId, actorId, signal) => withTenant(pool, companyId, async client => {
      if (signal.aborted) throw new Error("Assistant read cancelled");
      await client.query("SET LOCAL statement_timeout = 3000");
      return readCustomerCount(client, companyId, actorId);
    })));
    for (const tool of BUSINESS_COUNT_TOOLS) {
      assistantRegistry.register(businessCountDefinition(tool, (companyId, actorId, capability, signal) => withTenant(pool, companyId, async client => {
        if (signal.aborted) throw new Error("Assistant read cancelled");
        await client.query("SET LOCAL statement_timeout = 3000");
        return readBusinessCount(client, companyId, actorId, capability);
      })));
    }
  }
  registerAssistantReadRoutes(app, { registry: assistantRegistry, authenticate: authenticateToken as RequestHandler, requireMember: customerAccess(pool) as RequestHandler });
  app.get("/api/workforce/health", authenticateToken, requireRole("admin"), workforceHealthHandler);
  // Agent writes (create, configure, pause, resume, retire) use the Postgres roster, so they survive a restart and match
  // what the server stores. The retire guard reads running work through the run store. With no active catalogue the
  // roster is unset and those routes return 503 (fail closed).
  const adminDbPool = (await import("../../db")).pool as unknown as SqlExecutor;
  const adminCatalogue = getActiveCatalogue();
  const adminRoster = adminCatalogue ? createPgRoster({ db: adminDbPool, catalogue: adminCatalogue }) : undefined;
  const adminRunStore = createPgRunStore(adminDbPool);
  // Native read-only activity/review paths take precedence over the legacy
  // platform admin router. Its write guards and approval mutation routes stay untouched.
  app.use(createCockpitRouter({nativeRead:createNativeCockpitReader(pool)}, { authenticate: authenticateToken as RequestHandler, requireCompanyScope: requireCompanyScope(), requireApprover: customerAccess(pool,true) as RequestHandler }));
  app.use(createWorkforceAdminRouter({
    controls: workforceControls,
    roster: adminRoster,
    getRuns: async (companyId: string) => agentRunsFromRecords(await adminRunStore.listRuns(companyId)),
    isRosterAgent: async (companyId: string, agentId: string) => (await adminRoster?.getAgent(companyId, agentId)) !== undefined,
  }, { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireAdmin: requireRole("admin") as unknown as import('express').RequestHandler, requireManager: requireRole("admin", "manager") as unknown as import('express').RequestHandler, requireCoordinatorOwner: customerAccess(pool, true) as RequestHandler, requireCompanyScope: requireCompanyScope() }));
  app.use((await import("../../workforce/runtime/shadow-routes.ts")).createShadowRouterForProduction((await import("../../db")).pool as unknown as import("../../workforce/runtime/shadow-routes.ts").ShadowPool, { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireCompanyScope: requireCompanyScope(), requireApprover: requireRole("admin", "manager") as unknown as import('express').RequestHandler }));
  // Internal MCP route (#383): read tools for the signed-in company's admins, mounted only when
  // VOLTAGENT_MCP_ENABLED is exactly "true". Not public: every call runs authenticate, admin role and company scope.
  {
    const { mountInternalMcp } = await import("../../integrations/voltagent/mcp/mount.ts");
    const { ApprovalService, poolTenantRunner } = await import("../../modules/approvals/index.ts");
    const { companyHealthLister } = await import("../../connectors/admin/health-source.ts");
    const mcpApprovals = new ApprovalService({ tenant: poolTenantRunner });
    const mounted = mountInternalMcp(app, {
      sources: {
        approvals: { listPending: (companyId: string, limit: number) => mcpApprovals.listApprovals(companyId, { status: "pending", limit }) },
        connectors: {
          list: async (companyId: string) => {
            const lister = companyHealthLister();
            return lister ? lister(companyId) : [];
          },
        },
        roster: adminRoster ? { listAgents: (companyId: string) => adminRoster.listAgents(companyId) } : undefined,
      },
      approvals: {
        getApproval: (companyId: string, id: string) => mcpApprovals.getApproval(companyId, id),
        markExecuted: (companyId: string, id: string, actorId: string | null) => mcpApprovals.markExecuted(companyId, id, actorId),
      },
    }, { authenticate: authenticateToken as unknown as RequestHandler, requireAdmin: customerAccess(pool, true) as RequestHandler, requireCompanyScope: requireCompanyScope() });
    if (mounted) logger.info("internal MCP route mounted", undefined, "VoltAgent");
  }
  // Task board and run history: native owner or admin membership, rechecked on every read (#489).
  // Business owners carry the default JWT role, so a JWT role check alone would refuse them.
  app.use(createTaskBoardRouter({ store: createPgRunStore((await import("../../db")).pool as unknown as SqlExecutor) }, { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireCompanyScope: requireCompanyScope(), requireAdminOrManager: customerAccess(pool, true) as RequestHandler }));
  app.use(createCompanyControlsRouter({}, { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireAdmin: requireRole("admin") as unknown as import('express').RequestHandler, requireCompanyScope: requireCompanyScope() }));


  // Webhook dead-letter listing: admin or manager only, company from the verified session.
  app.use(createDeadLetterRouter({}, { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireCompanyScope: requireCompanyScope(), requireApprover: requireRole("admin", "manager") as unknown as import('express').RequestHandler }));

  // Read the same persistent roster used by administration and internal MCP, never a new empty in-memory roster.
  // Native company membership is checked on every read; platform admin claims alone cannot grant tenant access.
  app.use(createWorkforceRosterRouter(
    { listAgents: adminRoster ? async (companyId: string) => {
      const agents = await adminRoster.listAgents(companyId);
      const controls = workforceControls.state.agents.get(companyId);
      return agents.map(agent => {
        const status = controls?.get(agent.agentId)?.status;
        // The in-process operator control may be more restrictive than the roster row.
        // Never replace a retired or otherwise inactive persisted agent with "active".
        if (agent.status !== 'active') return agent;
        if (status === 'disabled') return { ...agent, status: 'paused' as const };
        return status === 'paused' || status === 'retired' ? { ...agent, status } : agent;
      });
    } : undefined,
    // Agent detail (#1344): the same roster, the persistent run store and the operator controls. Read only.
    getAgentDetail: adminRoster && adminCatalogue ? (companyId: string, agentId: string) => loadAgentDetail({
      getAgent: (company, agent) => adminRoster.getAgent(company, agent),
      listRuns: (company) => adminRunStore.listRuns(company),
      roleName: (roleId) => getRole(adminCatalogue, roleId)?.name ?? null,
      controlState: () => workforceControls.state,
    }, companyId, agentId) : undefined },
    { authenticate: authenticateToken as unknown as import('express').RequestHandler, requireCompanyScope: requireCompanyScope(), requireApprover: customerAccess(pool, true) as RequestHandler },
  ));

  // Inbox and Marketing default OFF. If enabled, create verified PostgreSQL-backed
  // services and reject unprepared databases before exposing their routes.
  await registerVerifiedCommsRoutes(app, { authenticate: authenticateToken as RequestHandler,
    requireCompanyScope: requireCompanyScope(),
    requireRole: (...roles: string[]) => requireRole(...roles) as RequestHandler,
    pool: pool as unknown as TenantPool,
    schemaProbe: pool,
    auditWrite: logAuditEvent });

  // Comms campaigns, comms host only (requireModule('campaigns') inside the router). Mounted under /api/comms so it
  // does not share the legacy /api/campaigns paths. The store is a placeholder until DRAFT_campaigns is promoted, and
  // approvals and transport refuse every call, so nothing can be approved or sent. Settings and suppression are in memory.
  const commsNotConfigured = async (): Promise<never> => {
    throw new Error("comms: not configured for production");
  };
  const campaignApprovals: ApprovalPort = { gateAction: commsNotConfigured, getApproval: commsNotConfigured, markExecuted: commsNotConfigured };
  const campaignTransport: SendTransport = { send: commsNotConfigured };
  const setCommsActor: import('express').RequestHandler = (req, res, next) => {
    const userId = (req as AuthRequest).userId;
    if (typeof userId === "string" && userId !== "") res.locals.actor = { kind: "human", id: userId };
    next();
  };
  // Durable, company-scoped comms event sink for send audit. The company comes from the verified session (res.locals,
  // set by requireCompanyScope). If it is missing or not a UUID, no sink is set and the send paths record nothing.
  const setCommsEventSink: import('express').RequestHandler = (_req, res, next) => {
    const companyId = (res.locals as { companyId?: unknown }).companyId;
    if (typeof companyId === "string") {
      try {
        res.locals.commsEventSink = commsAudit.forCompanyDurable(companyId);
      } catch {
        delete res.locals.commsEventSink;
      }
    }
    next();
  };
  // Flag COMMS_CAMPAIGNS_ENABLED: new, unfinished module, so it defaults OFF. Set it to 1 to mount.
  const commsCampaignsEnabled = featureEnabled("COMMS_CAMPAIGNS_ENABLED", false);
  logger.info(`[flags] COMMS_CAMPAIGNS_ENABLED=${commsCampaignsEnabled ? "on" : "off"} (default off)`);
  if (commsCampaignsEnabled) {
    // Suppression is durable in PostgreSQL (migration 0027). Each request reloads its company's rows
    // before the router runs, so a bounce or STOP recorded before a restart is still honoured.
    const suppression = createDurableSuppressionList({
      persistence: createPostgresSuppressionPersistence({ pool: pool as unknown as TenantPool }),
      audit: commsAudit.audit,
      clock: () => new Date().toISOString(),
    });
    const warmSuppression: import('express').RequestHandler = async (_req, res, next) => {
      const companyId = (res.locals as { companyId?: unknown }).companyId;
      try {
        if (typeof companyId !== "string") throw new TypeError("missing_company");
        await suppression.warm(companyId);
        next();
      } catch (error) {
        // Fail closed: the router is not reached when suppression cannot be loaded.
        next(error);
      }
    };
    app.use(
      "/api/comms",
      authenticateToken as unknown as import('express').RequestHandler,
      requireCompanyScope(),
      setCommsActor,
      setCommsEventSink,
      deskModeMiddleware(DEFAULT_MODE_CONFIG) as unknown as import('express').RequestHandler,
      warmSuppression,
      createCampaignRouterForProduction({
        store: createDrizzleCampaignStore(),
        approvals: campaignApprovals,
        transport: campaignTransport,
        companySettings: createCompanySettingsStore({ pool: pool as unknown as TenantPool }),
        suppression,
        // Role guard factory, as on main (commit ebe4fe3): the router calls it with the roles it needs.
        requireRole: (...roles: string[]) => requireRole(...roles) as unknown as import('express').RequestHandler,
      }),
    );
  }
}
