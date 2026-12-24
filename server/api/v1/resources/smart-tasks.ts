/**
 * /api/v1/smart-tasks (#1407 plan item 8, first slice): read the business's Smart Tasks and their recent runs.
 * Owner or admin. Stored configuration and run history only, not proof of rollout or dispatch readiness.
 * Read only: enabling, pausing and changing a Smart Task stay on the Settings routes
 * (/api/desk/business/smart-tasks/*) until a later slice moves them over on the same settings services.
 *
 * Every read goes through the kernel's single tenant transaction, so the company comes only from the
 * sign-in token and row security limits each query to that business.
 */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';
import type { SqlExecutor } from '../../../workforce/runtime/pg-store.ts';
import { createDefinitionStore } from '../../../workforce/smart-tasks/definition-store.ts';
import { createCalendarCursorStore } from '../../../workforce/smart-tasks/calendar-cursor-store.ts';
import { getTemplate } from '../../../workforce/smart-tasks/templates.ts';
import { listQuery, pageOf, readPage, type V1Route } from '../kernel.ts';

/** The four supported configuration records, in Settings order; not a claim of rollout readiness. */
export const OWNER_SMART_TASKS = Object.freeze(['overdue-invoice-check', 'quote-follow-up', 'booking-confirmation-reminder', 'job-completion'] as const);
type OwnerTaskId = (typeof OWNER_SMART_TASKS)[number];
const RUN_PHASES = ['ready', 'executing', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'uncertain'] as const;

export const smartTaskRecord = z.object({
  id: z.enum(OWNER_SMART_TASKS),
  name: z.string().min(1).max(120),
  state: z.enum(['not_configured', 'draft', 'active', 'paused', 'cancelled']).describe('Stored configuration state only, not verified execution or rollout readiness.'),
  revision: z.number().int().min(1).nullable(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/).nullable(),
  /** Set for a daily task while its schedule is registered: the local time and the business timezone. */
  schedule: z.object({ at: z.string().regex(/^\d{2}:\d{2}$/), timezone: z.string().min(1).max(64) }).strict().nullable().describe('Registered schedule for this exact active definition revision; not proof of dispatch.'),
}).strict();
export const smartTaskRun = z.object({
  runRef: z.string().regex(/^[0-9a-f]{64}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  phase: z.enum(RUN_PHASES),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();

function executor(client: TenantQueryClient): SqlExecutor {
  return { async query(sql, values) { return { rows: (await client.query<Record<string, unknown>>(sql, [...values])).rows, rowCount: null }; } };
}
function taskName(id: OwnerTaskId): string {
  return getTemplate(id)?.name ?? id;
}

/** One Smart Task as the business has it, or not_configured when it was never set up. */
export async function readSmartTask(client: TenantQueryClient, companyId: string, id: OwnerTaskId): Promise<z.infer<typeof smartTaskRecord>> {
  const db = executor(client);
  const definitions = createDefinitionStore(db);
  const current = await definitions.current(companyId, id);
  const head = current?.head ?? null;
  const cursor = head?.state === 'active' ? await createCalendarCursorStore(db).current(companyId, id) : null;
  if (head?.state === 'active') {
    // The pinned transaction is READ COMMITTED. A pause/reconfigure/resume can change the head
    // between these SELECTs; never attach a different activation's schedule or report an old
    // active head with no cursor when the current head changed. Revisions are monotonic.
    const fresh = (await definitions.current(companyId, id))?.head;
    if (!fresh || fresh.revision !== head.revision || fresh.currentVersion !== head.currentVersion ||
        fresh.state !== head.state || fresh.ownerUserId !== head.ownerUserId ||
        (cursor && (cursor.headRevision !== head.revision || cursor.version !== head.currentVersion))) {
      throw new BusinessHttpError(503, 'Smart Task configuration changed while it was being read. Refresh and try again.', 'SMART_TASK_SNAPSHOT_UNAVAILABLE');
    }
  }
  return smartTaskRecord.parse({
    id, name: taskName(id), state: head?.state ?? 'not_configured', revision: head?.revision ?? null, version: head?.currentVersion ?? null,
    schedule: cursor ? { at: cursor.schedule.at, timezone: cursor.schedule.timezone } : null,
  });
}

function instant(value: unknown): string {
  if (!(value instanceof Date) && typeof value !== 'string') throw new Error('Invalid stored run timestamp');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('Invalid stored run timestamp');
  return parsed.toISOString();
}
/** Recent runs, newest first. Stored rows that fail the checks are an internal error, never passed on. */
export async function listSmartTaskRuns(client: TenantQueryClient, companyId: string, id: OwnerTaskId, limit: number, offset: number) {
  const { rows } = await client.query<Record<string, unknown>>(
    'SELECT run_key, task_version, phase, created_at, updated_at FROM public.smart_task_run_claims WHERE company_id=$1 AND task_id=$2 ORDER BY updated_at DESC, run_key DESC LIMIT $3 OFFSET $4',
    [companyId, id, limit, offset]);
  return rows.map(row => smartTaskRun.parse({ runRef: row.run_key, version: row.task_version, phase: row.phase, createdAt: instant(row.created_at), updatedAt: instant(row.updated_at) }));
}

const taskParams = z.object({ taskId: z.string().min(1).max(64) }).strict();
function ownerTask(taskId: unknown): OwnerTaskId {
  if (typeof taskId === 'string' && (OWNER_SMART_TASKS as readonly string[]).includes(taskId)) return taskId as OwnerTaskId;
  throw new BusinessHttpError(404, 'That Smart Task is not available for this business.', 'NOT_FOUND');
}

export const smartTaskRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/smart-tasks', operationId: 'listSmartTasks', tag: 'Smart Tasks', summary: 'List stored Smart Task configuration, not dispatch readiness',
    query: listQuery, response: smartTaskRecord, list: true,
    run: async (client, companyId, input) => {
      const { limit, offset } = readPage(input.query);
      const ids = OWNER_SMART_TASKS.slice(offset, offset + limit);
      const items = [];
      for (const id of ids) items.push(await readSmartTask(client, companyId, id));
      return pageOf(items, limit, offset);
    },
  },
  {
    method: 'get', path: '/smart-tasks/:taskId', operationId: 'getSmartTask', tag: 'Smart Tasks', summary: 'Read one stored Smart Task configuration',
    params: taskParams, response: smartTaskRecord,
    run: (client, companyId, input) => readSmartTask(client, companyId, ownerTask(input.params.taskId)),
  },
  {
    method: 'get', path: '/smart-tasks/:taskId/runs', operationId: 'listSmartTaskRuns', tag: 'Smart Tasks', summary: 'List one Smart Task\'s recent runs, newest first',
    params: taskParams, query: listQuery, response: smartTaskRun, list: true,
    run: async (client, companyId, input) => {
      const id = ownerTask(input.params.taskId);
      const { limit, offset } = readPage(input.query);
      return pageOf(await listSmartTaskRuns(client, companyId, id, limit, offset), limit, offset);
    },
  },
]);
