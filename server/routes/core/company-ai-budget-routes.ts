// #1089: mount the existing owner-only, revisioned monthly budget authority.
// No grant, provider call, key provisioning, or second ledger is introduced here.
import type { Express, RequestHandler, Response } from "express";
import type { AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope.ts";
import { apiRateLimiter } from "../../middleware/rateLimiter.ts";
import { createCompanyAiBudgetStore, type BudgetChange } from "../../workforce/runtime/company-ai-budget.ts";
import type { TenantPool } from "../../infrastructure/database/tenant-context.ts";

export const COMPANY_AI_BUDGET_PATH = "/api/workforce/company-ai-budget";
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function parseChange(value: unknown): BudgetChange | null {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const body = value as Record<string, unknown>;
  if (Reflect.ownKeys(body).length !== 3 ||
      !Object.hasOwn(body, "companyMonthlyTokens") ||
      !Object.hasOwn(body, "companyMonthlyAudMicros") ||
      !Object.hasOwn(body, "expectedRevision")) return null;
  const { companyMonthlyTokens: tokens, companyMonthlyAudMicros: micros, expectedRevision: revision } = body;
  if ((tokens === null && micros === null) ||
      (tokens !== null && !positive(tokens)) ||
      (micros !== null && !positive(micros)) ||
      (revision !== null && (!positive(revision) || revision >= 2147483647))) return null;
  return { companyMonthlyTokens: positive(tokens) ? tokens : null, companyMonthlyAudMicros: positive(micros) ? micros : null, expectedRevision: positive(revision) ? revision : null };
}

export function registerCompanyAiBudgetRoutes(app: Express, deps: { pool: TenantPool; authenticate: RequestHandler }) {
  const store = createCompanyAiBudgetStore(deps.pool);
  const handler = (write: boolean, usage = false): RequestHandler => async (req: AuthRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const actor = req.userId;
    if (typeof actor !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/.test(actor) || req.user?.id !== actor) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    try {
      const companyId = getCompanyScope(req);
      if (Object.keys(req.query).length) {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
      if (!write) {
        if (req.body !== undefined && (req.body === null || Object.getPrototypeOf(req.body) !== Object.prototype || Object.keys(req.body).length)) {
          res.status(400).json({ error: "invalid_request" });
          return;
        }
        if (usage) res.json({ companyId, actorId: actor, ...await store.readUsage(companyId, actor) });
        else res.json({ companyId, actorId: actor, budget: await store.read(companyId, actor) });
        return;
      }
      const change = parseChange(req.body);
      if (!change) {
        res.status(400).json({ error: "invalid_budget" });
        return;
      }
      res.json({ companyId, actorId: actor, budget: await store.set(companyId, actor, change) });
    } catch (error) {
      const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
      if (error instanceof CompanyScopeError || code === "42501") {
        res.status(403).json({ error: "owner_required" });
      } else if (code === "40001") {
        res.status(409).json({ error: "budget_changed" });
      } else {
        // Do not disclose database messages, provider credentials, or other tenants.
        res.status(503).json({ error: "budget_unavailable" });
      }
    }
  };
  app.get(COMPANY_AI_BUDGET_PATH + "/usage", deps.authenticate, apiRateLimiter, handler(false, true));
  app.get(COMPANY_AI_BUDGET_PATH, deps.authenticate, apiRateLimiter, handler(false));
  app.put(COMPANY_AI_BUDGET_PATH, deps.authenticate, apiRateLimiter, handler(true));
}
