import type { Express, RequestHandler, Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope";
import { withTenant } from "../../infrastructure/database/tenant-context";
import { changeAssignedVisit, listAssignedVisits } from "../../modules/business/job-read.ts";
import { registerFieldDayRoutes } from "./field-day-routes";

// Native member self-service surface. Do not weaken businessHandler's owner/admin
// boundary; this endpoint accepts no caller-supplied staff or tenant identity.
const query = z.object({ offset: z.string().regex(/^(0|[1-9][0-9]{0,5})$/).transform(Number).refine(n => n <= 100000 && n % 100 === 0).optional() }).strict();
const visitParams = z.object({ jobId: z.string().uuid(), visitId: z.string().uuid() }).strict();
const visitChange = z.discriminatedUnion("status", [z.object({ status: z.literal("arrived") }).strict(), z.object({ status: z.literal("in_progress") }).strict(), z.object({ status: z.literal("completed"), completionNote: z.string().trim().min(1).max(4000) }).strict()]);
const lifecycleMessages = new Map([["Schedule job before recording visit activity","Ask your administrator to schedule the job first."],["Start job before completing visit","Ask your administrator to start the parent job first."],["Invalid visit transition","Reload the visit and use its next available status."],["Completion evidence replay conflict","Different completion evidence is already recorded. Refresh and reconcile."],["Staff assignment required","The visit is no longer assigned."]]);
export function registerAssignedVisitRoutes(app: Express, deps: { pool: Pool; authenticate: RequestHandler } = { pool, authenticate: authenticateToken as RequestHandler }): void {
  registerFieldDayRoutes(app,deps);
  app.get("/api/desk/business/my-visits", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, deps.authenticate, async (req: AuthRequest, res: Response) => {
    const actor = req.userId;
    if (typeof actor !== "string" || !actor || req.user?.id !== actor) { res.status(401).json({ error: "Authentication required" }); return; }
    const parsed = query.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "Invalid visit page request" }); return; }
    try {
      const company = getCompanyScope(req), offset = parsed.data.offset ?? 0;
      const data = await withTenant(deps.pool, company, async client => {
        const role = (await client.query<{ role: unknown }>("SELECT public.business_actor_role($1,$2) AS role", [company, actor])).rows[0]?.role;
        if (role !== "owner" && role !== "admin" && role !== "member") return null;
        const rows = await listAssignedVisits(client, company, actor, 101, offset);
        return { companyId: company, actorId: actor, rows: rows.slice(0,100), offset, hasMore: rows.length > 100 && offset < 100000 };
      }, { appRole: "desk_app" });
      if (!data) { res.status(403).json({ error: "Current company membership required" }); return; }
      res.json({ data });
    } catch (error) {
      if (error instanceof CompanyScopeError) { res.status(403).json({ error: "Company scope required" }); return; }
      res.status(500).json({ error: "Assigned visits unavailable" });
    }
  });
  app.patch("/api/desk/business/my-visits/:jobId/:visitId/status", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, deps.authenticate, async (req: AuthRequest, res: Response) => {
    const actor = req.userId;
    if (typeof actor !== "string" || !actor || req.user?.id !== actor) { res.status(401).json({ error: "Authentication required" }); return; }
    const params = visitParams.safeParse(req.params), input = visitChange.safeParse(req.body);
    if (!params.success || !input.success || Object.keys(req.query).length) { res.status(400).json({ error: "Invalid visit status request" }); return; }
    try {
      const company = getCompanyScope(req), { jobId, visitId } = params.data, change = input.data;
      const result = await withTenant(deps.pool, company, async client => {
        const role = (await client.query<{ role: unknown }>("SELECT public.business_actor_role($1,$2) AS role", [company, actor])).rows[0]?.role;
        if (role !== "owner" && role !== "admin" && role !== "member") return { denied: true } as const;
        const data = await changeAssignedVisit(client, company, actor, jobId, visitId, change);
        return data ? { data } as const : { missing: true } as const;
      }, { appRole: "desk_app" });
      if ("denied" in result) { res.status(403).json({ error: "Current company membership required" }); return; }
      if ("missing" in result) { res.status(404).json({ error: "Assigned visit not found" }); return; }
      res.json(result);
    } catch (error) {
      if (error instanceof CompanyScopeError) { res.status(403).json({ error: "Company scope required" }); return; }
      const message = error instanceof Error ? lifecycleMessages.get(error.message) : undefined;
      if (message) { res.status(409).json({ error: message }); return; }
      if (error && typeof error === "object" && "code" in error && ["23514","23503","40001","40P01"].includes(String(error.code))) { res.status(409).json({ error: "Visit changed or cannot be updated. Refresh and reconcile." }); return; }
      res.status(500).json({ error: "Visit update could not be confirmed. Refresh before retrying." });
    }
  });
}
