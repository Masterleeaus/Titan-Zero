/** Job and visit reads, and the staff member's own assigned visits, shared by the desk routes and
 * API v1 (#1407). Every call needs a pinned withTenant transaction and an upstream role check. */
import { z } from 'zod';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { changeJobVisit } from './job-visit-store.mjs';
import { isUnchangedBusinessRow } from './business-mutation-result.mjs';

type Client = Pick<TenantQueryClient, 'query'>;
type Row = Record<string, unknown>;
export const JOB_COLUMNS = 'id,company_id AS "companyId",client_id AS "clientId",property_id AS "propertyId",title,status,total_cents AS "totalCents",currency,completed_at AS "completedAt"';
export const VISIT_COLUMNS = 'id,company_id AS "companyId",work_order_id AS "workOrderId",assigned_user_id AS "assignedUserId",status,scheduled_start AS "scheduledStart",scheduled_end AS "scheduledEnd",arrived_at AS "arrivedAt",completed_at AS "completedAt",tech_notes AS "techNotes"';
const CANONICAL_STAFF_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function listJobs(db: Client, companyId: string, limit: number, offset: number) {
  return (await db.query<Row>(`SELECT ${JOB_COLUMNS} FROM work_orders WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3`, [companyId, limit, offset])).rows;
}
export async function readJob(db: Client, companyId: string, jobId: string) {
  return (await db.query<Row>(`SELECT ${JOB_COLUMNS} FROM work_orders WHERE company_id=$1 AND id=$2`, [companyId, jobId])).rows[0] ?? null;
}
/** Null when the job isn't in this business; earliest first. */
export async function listJobVisits(db: Client, companyId: string, jobId: string, limit = 100, offset = 0) {
  const job = (await db.query('SELECT id FROM work_orders WHERE company_id=$1 AND id=$2', [companyId, jobId])).rows[0];
  if (!job) return null;
  return (await db.query<Row>(`SELECT ${VISIT_COLUMNS} FROM visits WHERE company_id=$1 AND work_order_id=$2 ORDER BY scheduled_start,id LIMIT $3 OFFSET $4`, [companyId, jobId, limit, offset])).rows;
}

/** The signed-in staff member's own visits: open ones first, then by start. Legacy non-UUID accounts hold none. */
export async function listAssignedVisits(db: Client, companyId: string, actor: string, limit: number, offset: number) {
  if (!CANONICAL_STAFF_ID.test(actor)) return [];
  return (await db.query<Row>(
    `SELECT v.id,v.company_id AS "companyId",v.work_order_id AS "jobId",
    v.assigned_user_id AS "assignedUserId",j.title,v.status,j.status AS "jobStatus",
    v.scheduled_start AS "scheduledStart",v.scheduled_end AS "scheduledEnd",
    v.arrived_at AS "arrivedAt",v.completed_at AS "completedAt"
    FROM visits v JOIN work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id
    WHERE v.company_id=$1 AND v.assigned_user_id=$2::uuid
    ORDER BY CASE WHEN v.status IN ('scheduled','arrived','in_progress') THEN 0 ELSE 1 END,
    v.scheduled_start,v.id LIMIT $3 OFFSET $4`, [companyId, actor, limit, offset])).rows;
}
export type AssignedVisitChange = { status: 'arrived' | 'in_progress' } | { status: 'completed'; completionNote: string };
/** Changes a visit only if it is assigned to the actor. Null: not found or not theirs. One receipt per real change. */
export async function changeAssignedVisit(db: Client, companyId: string, actor: string, jobId: string, visitId: string, change: AssignedVisitChange) {
  if (!CANONICAL_STAFF_ID.test(actor)) return null;
  // Same parent-before-child lock order as the canonical writer and assignment.
  const job = (await db.query('SELECT id FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE', [companyId, jobId])).rows[0];
  if (!job) return null;
  const assignment = (await db.query('SELECT id FROM visits WHERE company_id=$1 AND work_order_id=$2 AND id=$3 AND assigned_user_id=$4::uuid FOR UPDATE', [companyId, jobId, visitId, actor])).rows[0];
  if (!assignment) return null;
  const row = await changeJobVisit(db, companyId, jobId, visitId, change.status, change.status === 'completed' ? change.completionNote : null);
  if (!row || row.assignedUserId !== actor || row.status !== change.status) throw Error('Visit outcome mismatch');
  // Existing 0044a restricted audit insert policy. Same pinned transaction;
  // no receipt on canonical no-op, no client-supplied audit identity or action.
  if (!isUnchangedBusinessRow(row)) {
    try {
      await db.query("INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity) VALUES($1,$2,'business.visit.transition','visit',$3,$4::jsonb,'info')", [companyId, actor, visitId, JSON.stringify({ status: change.status, source: 'assigned-staff' })]);
    } catch (cause) { throw new Error('Assigned visit audit failed', { cause }); }
  }
  return { id: row.id, companyId: row.companyId, assignedUserId: row.assignedUserId, status: row.status, arrivedAt: row.arrivedAt, completedAt: row.completedAt };
}

const at = z.string().datetime().nullable();
const jobStatus = z.enum(['draft','scheduled','in_progress','completed','cancelled']);
const visitStatus = z.enum(['scheduled','arrived','in_progress','completed','cancelled']);
export const jobStatusRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), status: jobStatus, completedAt: at }).strict();
export const jobRecord = jobStatusRecord.extend({ clientId: z.string().uuid(), propertyId: z.string().uuid().nullable(), title: z.string(), totalCents: z.number().int().nullable(), currency: z.string().nullable() }).strict();
export const visitRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), workOrderId: z.string().uuid(), assignedUserId: z.string().uuid().nullable(), status: visitStatus, scheduledStart: z.string().datetime(), scheduledEnd: z.string().datetime(), arrivedAt: at, completedAt: at, techNotes: z.string().nullable() }).strict();
export const assignedVisitRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), jobId: z.string().uuid(), assignedUserId: z.string().uuid(), title: z.string(), status: visitStatus, jobStatus, scheduledStart: z.string().datetime(), scheduledEnd: z.string().datetime(), arrivedAt: at, completedAt: at }).strict();
export const assignedVisitChangeResult = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), assignedUserId: z.string().uuid(), status: visitStatus, arrivedAt: at, completedAt: at }).strict();
