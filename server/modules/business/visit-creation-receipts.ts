/** A durable receipt, canonical visit and audit commit together. Internal v1
 * retains its original hash domain; the keyed native desk route uses a distinct
 * domain under the same company/key lock and table. */
import { createHash } from 'node:crypto';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { BusinessHttpError } from './business-http.mjs';
import { createJobVisit } from './job-visit-store.mjs';
import { unchangedBusinessRow } from './business-mutation-result.mjs';
import { VISIT_COLUMNS } from './job-read.ts';

type Receipt = { visit_id: string; job_id: string; request_hash: string };
const reused = () => new BusinessHttpError(409,
  'This Idempotency-Key was already used for a different, changed or deleted visit. Reconcile the original request before scheduling anything new.',
  'IDEMPOTENCY_KEY_REUSED');

export async function createJobVisitOnce(db: TenantQueryClient, companyId: string, actor: string, jobId: string,
  key: string, start: Date, end: Date, origin: 'v1' | 'native' = 'v1') {
  if (!(start instanceof Date) || !(end instanceof Date) || !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) || end <= start) throw new TypeError('Invalid visit interval');
  const hash = createHash('sha256').update(JSON.stringify([origin === 'native' ? 'visit.create.native' : 'visit.create.v1', actor, jobId, start.toISOString(), end.toISOString()])).digest('hex');
  // This transaction-level key lock is company scoped; possible hash collision
  // only serializes unrelated requests. Parent is then locked exactly as in
  // the canonical store, before inspecting or locking a visit.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
    [companyId.toLowerCase() + ':api-v1-visit-create:' + key]);
  const parent = (await db.query('SELECT id FROM public.work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE', [companyId, jobId])).rows[0];
  if (!parent) return null;
  const receipt = (await db.query<Receipt>('SELECT visit_id,job_id,request_hash FROM public.api_v1_visit_creation_receipts WHERE company_id=$1 AND idempotency_key=$2', [companyId, key])).rows[0];
  if (receipt) {
    if (receipt.job_id !== jobId || receipt.request_hash !== hash) throw reused();
    // Only an unchanged original row can replay. Compare timestamps inside SQL
    // (including original creation identity), not JS rounded timestamps.
    const original = (await db.query(`SELECT ${VISIT_COLUMNS} FROM public.visits v
      WHERE v.company_id=$1 AND v.work_order_id=$2 AND v.id=$3
      AND v.scheduled_start=$4 AND v.scheduled_end=$5 AND v.updated_at=v.created_at
      AND v.status='scheduled' AND v.assigned_user_id IS NULL AND v.arrived_at IS NULL
      AND v.completed_at IS NULL AND v.tech_notes IS NULL
      AND EXISTS(SELECT 1 FROM public.api_v1_visit_creation_receipts r
        WHERE r.company_id=v.company_id AND r.idempotency_key=$6 AND r.visit_id=v.id AND r.visit_created_at=v.created_at)
      FOR UPDATE`, [companyId, jobId, receipt.visit_id, start, end, key])).rows[0];
    if (!original) throw reused();
    return unchangedBusinessRow(original);
  }
  const visit = await createJobVisit(db, companyId, jobId, start, end);
  if (!visit) return null;
  const saved = await db.query(`INSERT INTO public.api_v1_visit_creation_receipts(company_id,idempotency_key,job_id,visit_id,request_hash,visit_created_at)
    SELECT company_id,$2,work_order_id,id,$5,created_at FROM public.visits
    WHERE company_id=$1 AND work_order_id=$3 AND id=$4 RETURNING visit_id`, [companyId, key, jobId, visit.id, hash]);
  if (saved.rows.length !== 1) throw Error('Visit creation receipt unavailable');
  return visit;
}
