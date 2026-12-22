import type { Express, RequestHandler, Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope";
import { withTenant } from "../../infrastructure/database/tenant-context";
import { changeJobVisit } from "../../modules/business/job-visit-store.mjs";
import { isUnchangedBusinessRow } from "../../modules/business/business-mutation-result.mjs";
import { registerFieldDayRoutes } from "./field-day-routes";

// Native member self-service surface. Do not weaken businessHandler's owner/admin
// boundary; this endpoint accepts no caller-supplied staff or tenant identity.
const query = z.object({ offset: z.string().regex(/^(0|[1-9][0-9]{0,5})$/).transform(Number).refine(n => n <= 100000 && n % 100 === 0).optional() }).strict();
const canonicalStaffId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
        // Non-UUID legacy accounts cannot hold canonical UUID assignments.
        if (!canonicalStaffId.test(actor)) return { companyId: company, actorId: actor, rows: [], offset, hasMore: false };
        const rows = (await client.query(
          `SELECT v.id,v.company_id AS "companyId",v.work_order_id AS "jobId",
          v.assigned_user_id AS "assignedUserId",j.title,v.status,j.status AS "jobStatus",
          v.scheduled_start AS "scheduledStart",v.scheduled_end AS "scheduledEnd",
          v.arrived_at AS "arrivedAt",v.completed_at AS "completedAt"
          FROM visits v JOIN work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id
          WHERE v.company_id=$1 AND v.assigned_user_id=$2::uuid
          ORDER BY CASE WHEN v.status IN ('scheduled','arrived','in_progress') THEN 0 ELSE 1 END,
          v.scheduled_start,v.id LIMIT 101 OFFSET $3`, [company, actor, offset])).rows;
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
        if (!canonicalStaffId.test(actor)) return { missing: true } as const;
        // Same parent-before-child lock order as the canonical writer and assignment.
        const job = (await client.query("SELECT id FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE",[company,jobId])).rows[0];
        if (!job) return { missing: true } as const;
        const assignment = (await client.query("SELECT id FROM visits WHERE company_id=$1 AND work_order_id=$2 AND id=$3 AND assigned_user_id=$4::uuid FOR UPDATE",[company,jobId,visitId,actor])).rows[0];
        if (!assignment) return { missing: true } as const;
        const row = await changeJobVisit(client,company,jobId,visitId,change.status,change.status==="completed"?change.completionNote:null);
        if (!row || row.assignedUserId !== actor || row.status !== change.status) throw Error("Visit outcome mismatch");
        // Existing 0044a restricted audit insert policy. Same pinned transaction;
        // no receipt on canonical no-op, no client-supplied audit identity or action.
        if (!isUnchangedBusinessRow(row)) {
          try {
            await client.query("INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity) VALUES($1,$2,'business.visit.transition','visit',$3,$4::jsonb,'info')",[company,actor,visitId,JSON.stringify({status:change.status,source:"assigned-staff"})]);
          } catch (cause) { throw new Error("Assigned visit audit failed",{cause}); }
        }
        return { data: { id: row.id, companyId: row.companyId, assignedUserId: row.assignedUserId, status: row.status, arrivedAt: row.arrivedAt, completedAt: row.completedAt } } as const;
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
