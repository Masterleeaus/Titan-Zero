import { readExceptionSummary } from '../modules/business/operations-review/exception-store.mjs';
import { countOutstandingQuotes } from '../modules/business/quote-outstanding.mjs';
import { inspectOverdueServiceInvoices } from '../modules/business/service-invoice-overdue.mjs';
import type { TenantQueryClient } from '../infrastructure/database/tenant-context.ts';
import type { ToolDefinition } from '../workforce/runtime/tool-registry.ts';

export const JOB_COUNT_TOOL = 'workspace.jobs.count';
export const OVERDUE_COUNT_TOOL = 'workspace.invoices.overdue_count';
export const QUOTE_FOLLOW_UP_COUNT_TOOL = 'workspace.quotes.follow_up_count';
export const UNASSIGNED_VISIT_COUNT_TOOL = 'workspace.visits.unassigned_count';
export const PAST_VISIT_COUNT_TOOL = 'workspace.visits.past_scheduled_count';
export const UNBILLED_JOB_COUNT_TOOL = 'workspace.jobs.completed_unbilled_count';
export const OPEN_JOB_NO_VISIT_COUNT_TOOL = 'workspace.jobs.no_active_visit_count';
export const EXPIRED_QUOTE_COUNT_TOOL = 'workspace.quotes.past_expiry_count';
export const EXPIRING_QUOTE_COUNT_TOOL = 'workspace.quotes.expiring_count';
export const DRAFT_INVOICE_COUNT_TOOL = 'workspace.invoices.unissued_count';
export const BUSINESS_COUNT_TOOLS = Object.freeze([JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL, QUOTE_FOLLOW_UP_COUNT_TOOL, UNASSIGNED_VISIT_COUNT_TOOL, PAST_VISIT_COUNT_TOOL, UNBILLED_JOB_COUNT_TOOL, OPEN_JOB_NO_VISIT_COUNT_TOOL, EXPIRED_QUOTE_COUNT_TOOL, EXPIRING_QUOTE_COUNT_TOOL, DRAFT_INVOICE_COUNT_TOOL] as const);
export type BusinessCountTool = typeof BUSINESS_COUNT_TOOLS[number];
const exceptionBucket = (tool: BusinessCountTool) => {
  switch (tool) {
    case UNASSIGNED_VISIT_COUNT_TOOL: return 'visit_unassigned';
    case PAST_VISIT_COUNT_TOOL: return 'visit_past_scheduled';
    case UNBILLED_JOB_COUNT_TOOL: return 'completed_unbilled';
    case OPEN_JOB_NO_VISIT_COUNT_TOOL: return 'open_job_no_visit';
    case EXPIRED_QUOTE_COUNT_TOOL: return 'quote_past_expiry';
    case EXPIRING_QUOTE_COUNT_TOOL: return 'quote_expiring';
    case DRAFT_INVOICE_COUNT_TOOL: return 'invoice_draft';
    default: return null;
  }
};
export const businessCountBindings = Object.freeze([
  Object.freeze({ name: OPEN_JOB_NO_VISIT_COUNT_TOOL, aliases: Object.freeze(['open job without visit count', 'open jobs without active visits', 'how many open jobs without active visits', 'how many open jobs without active visits?']) }),
  Object.freeze({ name: EXPIRED_QUOTE_COUNT_TOOL, aliases: Object.freeze(['sent quote past expiry count', 'sent quotes past expiry', 'how many sent quotes past expiry', 'how many sent quotes past expiry?']) }),
  Object.freeze({ name: EXPIRING_QUOTE_COUNT_TOOL, aliases: Object.freeze(['expiring quote count', 'sent quotes expiring within seven days', 'how many sent quotes expiring within seven days', 'how many sent quotes expiring within seven days?']) }),
  Object.freeze({ name: DRAFT_INVOICE_COUNT_TOOL, aliases: Object.freeze(['draft invoice count', 'draft service invoices', 'how many draft service invoices', 'how many draft service invoices?']) }),
  Object.freeze({ name: UNASSIGNED_VISIT_COUNT_TOOL, aliases: Object.freeze(['unassigned visit count', 'count unassigned visits', 'how many unassigned visits', 'how many unassigned visits?', 'unassigned scheduled visits']) }),
  Object.freeze({ name: PAST_VISIT_COUNT_TOOL, aliases: Object.freeze(['past scheduled visit count', 'count past scheduled visits', 'how many past scheduled visits', 'how many past scheduled visits?', 'past scheduled visits']) }),
  Object.freeze({ name: UNBILLED_JOB_COUNT_TOOL, aliases: Object.freeze(['completed unbilled job count', 'count completed unbilled jobs', 'how many completed unbilled jobs', 'how many completed unbilled jobs?', 'completed jobs without invoices']) }),
  Object.freeze({ name: QUOTE_FOLLOW_UP_COUNT_TOOL, aliases: Object.freeze(['quote follow-up count', 'quotes due for follow-up', 'count quotes due for follow-up', 'how many quotes are due for follow-up', 'how many quotes are due for follow-up?', 'how many quotes need follow-up', 'how many quotes need follow-up?']) }),
  Object.freeze({ name: JOB_COUNT_TOOL, aliases: Object.freeze(['job count', 'count jobs', 'how many jobs do i have', 'how many jobs do i have?', 'how many jobs', 'how many jobs?', 'number of jobs', 'total jobs']) }),
  Object.freeze({ name: OVERDUE_COUNT_TOOL, aliases: Object.freeze(['overdue invoice count', 'count overdue invoices', 'how many overdue invoices do i have', 'how many overdue invoices do i have?', 'how many overdue invoices', 'how many overdue invoices?', 'overdue invoices', 'number of overdue invoices']) }),
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validActor = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
export const validBusinessCountTool = (value: unknown): value is BusinessCountTool => BUSINESS_COUNT_TOOLS.some(tool => tool === value);

/** Native owner/admin permission is checked on the same pinned connection as the read.
 * The human actor comes from the registry, not request params or model output. */
export async function readBusinessCount(db: Pick<TenantQueryClient, 'query'>, companyId: string, actorId: string, tool: BusinessCountTool): Promise<number> {
  if (!uuid.test(companyId) || !validActor(actorId) || !validBusinessCountTool(tool)) throw new Error('Invalid business read scope');
  const membership = await db.query<{ tenant: string; role: unknown }>(
    "SELECT current_setting('app.company_id',true) AS tenant, public.business_actor_role($1,$2) AS role", [companyId, actorId],
  );
  const row = membership.rows[0];
  if (membership.rows.length !== 1 || row?.tenant !== companyId || (row.role !== 'owner' && row.role !== 'admin')) throw new Error('Business read denied');
  if (tool === QUOTE_FOLLOW_UP_COUNT_TOOL) {
    const summary = await countOutstandingQuotes(db, companyId);
    if (!validCount(summary.count)) throw new Error('Business count unavailable');
    return summary.count;
  }
  if (tool === OVERDUE_COUNT_TOOL) {
    const summary: unknown = await inspectOverdueServiceInvoices(db, companyId);
    if (!summary || typeof summary !== 'object' || !('count' in summary) || !validCount(summary.count)) throw new Error('Business count unavailable');
    return summary.count;
  }
  // Reuse the operational review's canonical exception predicates. Each count is
  // one bucket, not a sum (the same visit may be in two buckets).
  const bucket = exceptionBucket(tool);
  if (bucket) {
    const summary = await readExceptionSummary(db, companyId);
    if (summary.companyId !== companyId.toLowerCase() || summary.automaticActionAuthorized !== false) throw new Error('Business count unavailable');
    const selected = summary.buckets.filter(entry => entry.key === bucket);
    if (selected.length !== 1 || !validCount(selected[0]?.count)) throw new Error('Business count unavailable');
    return selected[0].count;
  }
  const result = await db.query<{ tenant: string; count: string }>(
    "SELECT current_setting('app.company_id',true) AS tenant, count(*)::text AS count FROM public.work_orders WHERE company_id=$1::uuid AND company_id=nullif(current_setting('app.company_id',true),'')::uuid",
    [companyId],
  );
  const count = result.rows[0];
  if (result.rows.length !== 1 || count?.tenant !== companyId || typeof count.count !== 'string' || !/^(0|[1-9][0-9]*)$/.test(count.count) || !validCount(Number(count.count))) throw new Error('Business count unavailable');
  return Number(count.count);
}

export function businessCountDefinition(tool: BusinessCountTool, read: (companyId: string, actorId: string, tool: BusinessCountTool, signal: AbortSignal) => Promise<number>): ToolDefinition {
  if (!validBusinessCountTool(tool)) throw new Error('Unknown business count capability');
  return {
    id: tool, risk: 'low', access: 'read', category: 'other', schema: {}, timeoutMs: 5000,
    async handler(params, context) {
      if (Object.keys(params).length || !uuid.test(context.companyId) || !validActor(context.humanActorId) || context.signal.aborted) throw new Error('Business read denied');
      const count = await read(context.companyId, context.humanActorId, tool, context.signal);
      if (context.signal.aborted || !validCount(count)) throw new Error('Business count unavailable');
      return { count };
    },
  };
}
