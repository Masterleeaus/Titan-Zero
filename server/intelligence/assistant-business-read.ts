import { countOutstandingQuotes } from '../modules/business/quote-outstanding.mjs';
import { inspectOverdueServiceInvoices } from '../modules/business/service-invoice-overdue.mjs';
import type { TenantQueryClient } from '../infrastructure/database/tenant-context.ts';
import type { ToolDefinition } from '../workforce/runtime/tool-registry.ts';

export const JOB_COUNT_TOOL = 'workspace.jobs.count';
export const OVERDUE_COUNT_TOOL = 'workspace.invoices.overdue_count';
export const QUOTE_FOLLOW_UP_COUNT_TOOL = 'workspace.quotes.follow_up_count';
export type BusinessCountTool = typeof JOB_COUNT_TOOL | typeof OVERDUE_COUNT_TOOL | typeof QUOTE_FOLLOW_UP_COUNT_TOOL;
export const businessCountBindings = Object.freeze([
  Object.freeze({ name: QUOTE_FOLLOW_UP_COUNT_TOOL, aliases: Object.freeze(['quote follow-up count', 'quotes due for follow-up', 'count quotes due for follow-up', 'how many quotes are due for follow-up', 'how many quotes are due for follow-up?', 'how many quotes need follow-up', 'how many quotes need follow-up?']) }),
  Object.freeze({ name: JOB_COUNT_TOOL, aliases: Object.freeze(['job count', 'count jobs', 'how many jobs do i have', 'how many jobs do i have?', 'how many jobs', 'how many jobs?', 'number of jobs', 'total jobs']) }),
  Object.freeze({ name: OVERDUE_COUNT_TOOL, aliases: Object.freeze(['overdue invoice count', 'count overdue invoices', 'how many overdue invoices do i have', 'how many overdue invoices do i have?', 'how many overdue invoices', 'how many overdue invoices?', 'overdue invoices', 'number of overdue invoices']) }),
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validActor = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validTool = (value: unknown): value is BusinessCountTool => value === JOB_COUNT_TOOL || value === OVERDUE_COUNT_TOOL || value === QUOTE_FOLLOW_UP_COUNT_TOOL;

/** Native owner/admin permission is checked on the same pinned connection as the read.
 * The human actor comes from the registry, not request params or model output. */
export async function readBusinessCount(db: Pick<TenantQueryClient, 'query'>, companyId: string, actorId: string, tool: BusinessCountTool): Promise<number> {
  if (!uuid.test(companyId) || !validActor(actorId) || !validTool(tool)) throw new Error('Invalid business read scope');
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
  const result = await db.query<{ tenant: string; count: string }>(
    "SELECT current_setting('app.company_id',true) AS tenant, count(*)::text AS count FROM public.work_orders WHERE company_id=$1::uuid AND company_id=nullif(current_setting('app.company_id',true),'')::uuid",
    [companyId],
  );
  const count = result.rows[0];
  if (result.rows.length !== 1 || count?.tenant !== companyId || typeof count.count !== 'string' || !/^(0|[1-9][0-9]*)$/.test(count.count) || !validCount(Number(count.count))) throw new Error('Business count unavailable');
  return Number(count.count);
}

export function businessCountDefinition(tool: BusinessCountTool, read: (companyId: string, actorId: string, tool: BusinessCountTool, signal: AbortSignal) => Promise<number>): ToolDefinition {
  if (!validTool(tool)) throw new Error('Unknown business count capability');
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
