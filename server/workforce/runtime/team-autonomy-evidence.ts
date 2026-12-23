/**
 * Trusted earned-autonomy writer for Agent Team customer emails (#489, #931; migration 0087).
 *
 * Owner decision, 22 December 2026: a team email that the owner or an admin approved as written, and that was sent,
 * counts as one verified correct output. A declined draft is never recorded, so it neither counts nor resets anything.
 *
 * The tool registry calls recordApprovedSend after an approved team send ran. Nothing in the event is trusted on its
 * own: in one tenant transaction the writer re-reads the durable send record (migration 0085) and records only when it
 * shows 'sent' with a provider receipt and names the same approver, and only when that approver is currently the
 * company's owner or an admin. It then:
 *   1. records the output (record_autonomy_outcome), opening a supervision period at the first one;
 *   2. appends the approver's verification as correct (verify_autonomy_output; the producer can never verify itself);
 *   3. extends observed supervision from the last observed moment to now (every team email needs an approval, so the
 *      team was supervised throughout).
 * A repeat of the same send is a duplicate. Any failure records nothing and never affects the send itself.
 * Nothing here grants autonomy or changes what needs approval. Outgoing money is outside this scope.
 */
import { createHash, randomUUID } from 'node:crypto';
import { withTenant, type TenantPool, type TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { TEAM_AUTONOMY_DOMAINS, TEAM_EMAIL_AUTONOMY_ACTION, TEAM_EMAIL_AUTONOMY_POLICY_REVISION } from './team-autonomy-scope.ts';

export interface ApprovedTeamSend {
  companyId: string;
  teamId: string;
  /** The agent that produced the draft. */
  producerId: string;
  risk: string;
  /** The verified approval's decider, as the registry passes it (dashboard:<userId>). */
  approvedBy: string;
  /** The call key of the durable send record. */
  idempotencyKey: string;
}

export type TeamEvidenceResult = 'recorded' | 'duplicate' | 'skipped';

export interface TeamAutonomyEvidence {
  recordApprovedSend(event: ApprovedTeamSend): Promise<TeamEvidenceResult>;
}

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const KEY = /^[0-9a-f]{64}$/;
const RISKS = new Set(['low', 'medium', 'high', 'critical']);
const DASHBOARD = 'dashboard:';

/** The approver's user id, or null when the decision did not come from a signed-in person on the dashboard. */
export function approverUserId(approvedBy: unknown): string | null {
  if (typeof approvedBy !== 'string' || !approvedBy.startsWith(DASHBOARD)) return null;
  const id = approvedBy.slice(DASHBOARD.length);
  return ID.test(id) ? id : null;
}

function valid(e: ApprovedTeamSend): boolean {
  return !!e && typeof e.companyId === 'string' && /^[0-9a-f-]{36}$/i.test(e.companyId) &&
    TEAM_AUTONOMY_DOMAINS.includes(e.teamId) && typeof e.producerId === 'string' && ID.test(e.producerId) &&
    RISKS.has(e.risk) && typeof e.idempotencyKey === 'string' && KEY.test(e.idempotencyKey) && approverUserId(e.approvedBy) !== null;
}

/** Runs the writer on an open tenant transaction. Exported for tests that share a transaction. */
export async function recordApprovedTeamSend(db: TenantQueryClient, e: ApprovedTeamSend, newId: () => string = randomUUID): Promise<TeamEvidenceResult> {
  if (!valid(e)) return 'skipped';
  const actor = approverUserId(e.approvedBy) as string;
  const scope = [e.companyId, e.teamId, TEAM_EMAIL_AUTONOMY_ACTION, e.risk, TEAM_EMAIL_AUTONOMY_POLICY_REVISION];
  // Same lock as the evidence functions, so the epoch read below cannot change before they run.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1::uuid,$2::text,$3::text,$4::text,$5::text)::text,931))', scope);

  // Timestamps stay in PostgreSQL text form, so the exact microsecond values round-trip into the functions.
  const sent = (await db.query<{ status: string; provider_message_id: string | null; payload_sha256: string; approved_by: string; settled: string | null }>(
    `SELECT status, provider_message_id, payload_sha256, approved_by, settled_at::text AS settled FROM public.workforce_customer_email_outbox
      WHERE company_id = $1::uuid AND idempotency_key = $2`, [e.companyId, e.idempotencyKey])).rows[0];
  if (!sent || sent.status !== 'sent' || !sent.provider_message_id || sent.settled === null || sent.approved_by !== e.approvedBy) return 'skipped';

  const role = (await db.query<{ role: string | null }>('SELECT public.business_actor_role($1,$2) AS role', [e.companyId, actor])).rows[0]?.role;
  if (role !== 'owner' && role !== 'admin') return 'skipped';

  const active = (await db.query<{ epoch_id: string; stale: boolean }>(
    `SELECT epoch_id, $6::timestamptz < started_at AS stale FROM public.autonomy_supervision_epochs
      WHERE company_id = $1::uuid AND domain = $2 AND action = $3 AND risk = $4 AND policy_revision = $5 AND status = 'active'`,
    [...scope, sent.settled])).rows[0];
  if (active?.stale === true) return 'skipped';
  const epochId = active?.epoch_id ?? `team-epoch-${newId()}`;

  const recorded = (await db.query<{ result: string }>(
    'SELECT public.record_autonomy_outcome($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12) AS result',
    [...scope, epochId, e.idempotencyKey, sent.payload_sha256, e.producerId, `email:${e.idempotencyKey}`, sent.settled, true])).rows[0]?.result;
  if (recorded === 'duplicate') return 'duplicate';
  if (recorded !== 'recorded') return 'skipped';

  await db.query("SELECT public.verify_autonomy_output($1,$2,$3,$4,$5,$6,$7,$8,0,'correct') AS revision",
    [e.companyId, actor, e.teamId, TEAM_EMAIL_AUTONOMY_ACTION, e.risk, TEAM_EMAIL_AUTONOMY_POLICY_REVISION, e.idempotencyKey, sent.payload_sha256]);

  // Every team email needs an owner or admin approval, so the team was supervised from the last observed moment to
  // now. Extending through the verification time lets this output count at once, not only after the next send.
  const digest = createHash('sha256').update(JSON.stringify(['team-send-observation.v1', epochId, e.idempotencyKey])).digest('hex');
  await db.query(
    `SELECT public.advance_autonomy_supervision($1,$2,$3,$4,$5,$6,$7,$8,$9,ep.observed_through,clock_timestamp()) AS result
       FROM public.autonomy_supervision_epochs ep
      WHERE ep.company_id = $1::uuid AND ep.domain = $2 AND ep.action = $3 AND ep.risk = $4 AND ep.policy_revision = $5
        AND ep.epoch_id = $6 AND ep.status = 'active' AND ep.observed_through < clock_timestamp()`,
    [...scope, epochId, `obs:${e.idempotencyKey}`, 'approvals:team-send', digest]);
  return 'recorded';
}

/** The production writer over the app pool, on the restricted desk_app role. */
export function createPostgresTeamAutonomyEvidence(pool: TenantPool): TeamAutonomyEvidence {
  return {
    async recordApprovedSend(event) {
      if (!valid(event)) return 'skipped';
      return withTenant(pool, event.companyId, (db) => recordApprovedTeamSend(db, event), { appRole: 'desk_app' });
    },
  };
}
