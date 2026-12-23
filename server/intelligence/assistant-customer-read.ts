import { randomUUID } from 'node:crypto';
import { prepareLocalRequest } from './prepare-request.ts';
import { resolveFact } from './resolve-fact.ts';
import { chooseBestAction } from './best-action.ts';
import { matchExactIntent } from './exact-intent-match.ts';
import { projectReadCatalogue } from './read-catalogue.ts';
import { businessCountBindings, validBusinessCountTool, JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL, QUOTE_FOLLOW_UP_COUNT_TOOL, UNASSIGNED_VISIT_COUNT_TOOL, PAST_VISIT_COUNT_TOOL, UNBILLED_JOB_COUNT_TOOL, OPEN_JOB_NO_VISIT_COUNT_TOOL, EXPIRED_QUOTE_COUNT_TOOL, EXPIRING_QUOTE_COUNT_TOOL, DRAFT_INVOICE_COUNT_TOOL } from './assistant-business-read.ts';
import type { TrustedContext } from './contracts.ts';
import type { ToolRegistry, ToolDefinition } from '../workforce/runtime/tool-registry.ts';
import type { TenantQueryClient } from '../infrastructure/database/tenant-context.ts';

export const CUSTOMER_COUNT_TOOL = 'workspace.customers.count';
const aliases = Object.freeze(['customer count', 'count customers', 'how many customers', 'how many customers do i have', 'how many customers do i have?', 'how many customers?', 'number of customers', 'total customers']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validActor = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 255 && value.trim() === value;

/** Canonical tenant aggregate. Lock current membership on the same pinned transaction
 * as the read, even when invoked through the registry instead of the HTTP route.
 * Never cache counts or permissions: membership and records can change between requests. */
export async function readCustomerCount(db: Pick<TenantQueryClient, 'query'>, companyId: string, actorId: string): Promise<number> {
  if (!uuid.test(companyId) || !validActor(actorId)) throw new Error('Invalid customer count scope');
  const membership = await db.query<{ tenant: string; role: unknown }>(
    "SELECT current_setting('app.company_id',true) AS tenant, public.business_actor_role($1,$2) AS role", [companyId, actorId],
  );
  const member = membership.rows[0];
  if (membership.rows.length !== 1 || member?.tenant !== companyId ||
      (member.role !== 'owner' && member.role !== 'admin' && member.role !== 'member')) throw new Error('Customer count denied');
  const result = await db.query<{ tenant: string; count: string }>(
    "SELECT current_setting('app.company_id',true) AS tenant, count(*)::text AS count FROM public.clients WHERE company_id=$1::uuid AND company_id=nullif(current_setting('app.company_id',true),'')::uuid",
    [companyId],
  );
  const row = result.rows[0];
  if (result.rows.length !== 1 || row?.tenant !== companyId || typeof row.count !== 'string' || !/^(0|[1-9][0-9]*)$/.test(row.count) || !validCount(Number(row.count))) throw new Error('Customer count unavailable');
  return Number(row.count);
}

/** Only the production mount with a real tenant-pinned reader registers this tool. */
export function customerCountDefinition(read: (companyId: string, actorId: string, signal: AbortSignal) => Promise<number>): ToolDefinition {
  return {
    id: CUSTOMER_COUNT_TOOL, risk: 'low', access: 'read', category: 'other', schema: {}, timeoutMs: 5000,
    async handler(params, context) {
      if (Object.keys(params).length || !uuid.test(context.companyId) || !validActor(context.humanActorId) || context.signal.aborted) throw new Error('Invalid customer count request');
      const count = await read(context.companyId, context.humanActorId, context.signal);
      if (context.signal.aborted || !validCount(count)) throw new Error('Customer count unavailable');
      return { count };
    },
  };
}

export type AssistantReadAnswer =
  | { kind: 'answer'; text: string; count: number; source: 'clients' | 'work_orders' | 'service_invoices' | 'estimates' | 'unassigned_visits' | 'past_scheduled_visits' | 'completed_unbilled_jobs' | 'open_jobs_no_visit' | 'sent_quotes_past_expiry' | 'expiring_sent_quotes' | 'draft_service_invoices' }
  | { kind: 'clarify'; reason: 'choose_count' }
  | { kind: 'unsupported' | 'unavailable' };

/** Called ONLY after native authentication and current customer-directory membership check.
 * Do not accept bindings, company, actor or tool selection from the request body. */
export async function answerCustomerRead(registry: ToolRegistry | null, context: TrustedContext, text: unknown): Promise<AssistantReadAnswer> {
  if (!registry) return { kind: 'unavailable' };
  try {
    const bindings = [{ name: CUSTOMER_COUNT_TOOL, aliases }, ...businessCountBindings];
    const definitions = projectReadCatalogue(registry, bindings);
    if (!definitions.length) return { kind: 'unavailable' };
    const prepared = prepareLocalRequest(context, text, definitions, []);
    // An underspecified count must not pick a record type, even if only one
    // registry binding happens to be available. No data or permission claims.
    const vague = matchExactIntent(text, [{name:'clarify.count',aliases:['count','count records','how many','how many?','how many records','how many records?','how many invoices','how many invoices?','invoice count','count invoices']}]);
    if (prepared.kind === 'ambiguous' || (prepared.kind === 'unsupported' && vague.kind === 'matched')) return {kind:'clarify',reason:'choose_count'};
    // A recognized verified request whose binding is unavailable must not become a paid general reply.
    if (prepared.kind === 'unsupported' && matchExactIntent(text, bindings).kind === 'matched') return { kind: 'unavailable' };
    if (prepared.kind !== 'prepared' || Object.keys(prepared.intent.slots).length !== 0) return { kind: 'unsupported' };
    const toolId = prepared.intent.name;
    if (toolId !== CUSTOMER_COUNT_TOOL && !validBusinessCountTool(toolId)) return { kind: 'unsupported' };
    const result = await registry.invoke({ companyId: context.companyId, actor: { kind: 'human', userId: context.actorId }, toolId, params: {} });
    if (result.outcome !== 'executed' || result.toolId !== toolId || result.truncated || !validCount(result.output?.count)) return { kind: 'unavailable' };
    const count = result.output.count;
    if (toolId === QUOTE_FOLLOW_UP_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' quote' + (count === 1 ? '' : 's') + ' due for follow-up.', count, source: 'estimates' };
    if (toolId === UNASSIGNED_VISIT_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' unassigned scheduled visit' + (count === 1 ? '.' : 's.'), count, source: 'unassigned_visits' };
    if (toolId === PAST_VISIT_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' visit' + (count === 1 ? '' : 's') + ' still scheduled past the recorded end time.', count, source: 'past_scheduled_visits' };
    if (toolId === UNBILLED_JOB_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' completed job' + (count === 1 ? '' : 's') + ' without a service invoice after the 60-minute review grace.', count, source: 'completed_unbilled_jobs' };
    if (toolId === OPEN_JOB_NO_VISIT_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' scheduled or in-progress job' + (count === 1 ? '' : 's') + ' without an active or not-yet-ended scheduled visit.', count, source: 'open_jobs_no_visit' };
    if (toolId === EXPIRED_QUOTE_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' sent quote' + (count === 1 ? '' : 's') + ' past the recorded expiry.', count, source: 'sent_quotes_past_expiry' };
    if (toolId === EXPIRING_QUOTE_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' sent quote' + (count === 1 ? '' : 's') + ' due to expire in the next seven days.', count, source: 'expiring_sent_quotes' };
    if (toolId === DRAFT_INVOICE_COUNT_TOOL) return { kind: 'answer', text: 'Your company has ' + count + ' draft service invoice' + (count === 1 ? '' : 's') + '.', count, source: 'draft_service_invoices' };
    const noun = toolId === CUSTOMER_COUNT_TOOL ? 'customer' : toolId === JOB_COUNT_TOOL ? 'job' : 'overdue invoice';
    const source = toolId === CUSTOMER_COUNT_TOOL ? 'clients' : toolId === JOB_COUNT_TOOL ? 'work_orders' : 'service_invoices';
    return { kind: 'answer', text: 'Your company has ' + count + ' ' + noun + (count === 1 ? '.' : 's.'), count, source };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** Fixed, server-owned aggregate context. Each read uses the existing deterministic
 * preparation, registry, current native membership, tenant SQL and audit. No partial
 * context is returned on denial, missing capability or failure; no model call here. */
export interface AssistantOverview { kind: 'overview'; customers: number; jobs: number; overdueInvoices: number; recommendation: 'review_overdue' | 'none' }
/** Advisory policy: a known positive overdue count supports internal review.
 * No evidence about urgency of jobs, revenue or contact permission is present.
 * Scores are binary policy eligibility, not inferred probabilities. The revision
 * identifies this ephemeral observation, NOT a canonical database revision.
 * Never cache this projection or dispatch from a recommendation. */
function recommendOverview(context: TrustedContext, count: number, observedAt: number): AssistantOverview['recommendation'] {
  const now = Date.now(), expiresAt = context.nowMs + 30_000;
  if (!validCount(count) || now < observedAt || observedAt < context.nowMs || expiresAt <= now) return 'none';
  const revision = randomUUID();
  const fact = resolveFact({companyId:context.companyId,actorId:context.actorId,field:'overdue_count',nowMs:now,verifiedOnly:true}, [{
    companyId:context.companyId,actorId:context.actorId,field:'overdue_count',evidenceId:'overdue_count',revision,
    source:'canonical',value:count,verified:true,observedAt,expiresAt,
  }]);
  if (fact.kind !== 'known' || typeof fact.value !== 'number') return 'none';
  const scope = {companyId:context.companyId,subjectId:context.actorId,revision};
  const result = chooseBestAction(scope,{...scope,observedAt,expiresAt,candidates:[{
    optionId:'review_overdue',eligibility:fact.value>0?'eligible':'blocked',
    score:fact.value>0?1:0,confidence:1,coverage:1,
  }]},{confidence:1,coverage:1,margin:1},now);
  return result.status === 'recommend' && result.optionId === 'review_overdue' && result.authorityEffect === 'none' ? 'review_overdue' : 'none';
}
export async function readAssistantOverview(registry: ToolRegistry | null, context: TrustedContext): Promise<AssistantOverview | null> {
  const jobs = await answerCustomerRead(registry, context, 'job count');
  if (jobs.kind !== 'answer' || jobs.source !== 'work_orders') return null;
  const customers = await answerCustomerRead(registry, context, 'customer count');
  if (customers.kind !== 'answer' || customers.source !== 'clients') return null;
  // Finish with a fresh owner/admin-only read, not the member-readable count.
  // This also makes the advisory evidence the last observation.
  const overdue = await answerCustomerRead(registry, context, 'overdue invoice count');
  if (overdue.kind !== 'answer' || overdue.source !== 'service_invoices') return null;
  const observedAt = Date.now();
  return {kind:'overview', customers:customers.count, jobs:jobs.count, overdueInvoices:overdue.count,
    recommendation:recommendOverview(context,overdue.count,observedAt)};
}
