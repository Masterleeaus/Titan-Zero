/**
 * Durable repeat rule for Agent Team duty drafts (#489, #1218; migration 0084).
 *
 * A claim names one company, one duty, one source record (the quote or invoice id) and the exact draft payload hash.
 * claim() succeeds when no claim exists for that key, or the last one is older than the repeat window, and it takes
 * the claim in the same step, so two runs racing for the same item cannot both win. recent() lists live claims so a
 * run can leave repeats out before it applies its per-run cap. A changed payload (a new balance, a new expiry) is a
 * different key and may be claimed at once.
 *
 * This is the repeat rule only. It is not send idempotency: an approved send keeps its own receipt contract.
 */
import type { CompanyId } from '../../services/ai-runtime/types.ts';
import { withTenant, type TenantPool } from '../../infrastructure/database/tenant-context.ts';

export interface DutyItemKey { duty: string; sourceId: string; paramsSha256: string }

export interface DutyItemClaims {
  /** Keys claimed within the last windowDays days for this company and duty, as `${sourceId}\u0000${paramsSha256}`. */
  recent(companyId: CompanyId, duty: string, windowDays: number, now: Date): Promise<Set<string>>;
  /** Takes the claim when the key is free or its last claim is older than windowDays. True when this call took it. */
  claim(companyId: CompanyId, key: DutyItemKey, runId: string, windowDays: number, now: Date): Promise<boolean>;
  /**
   * Gives back a claim this run took, only when the run knows nothing came of it (the draft was refused before it was
   * staged or sent for approval). A claim held by another run is never touched.
   */
  release(companyId: CompanyId, key: DutyItemKey, runId: string): Promise<void>;
}

const SHA = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;

export function dutyItemId(sourceId: string, paramsSha256: string): string {
  return `${sourceId}\u0000${paramsSha256}`;
}

function validKey(key: DutyItemKey, runId: string, windowDays: number): boolean {
  return !!key && typeof key.duty === 'string' && key.duty !== '' &&
    typeof key.sourceId === 'string' && key.sourceId.length >= 1 && key.sourceId.length <= 128 &&
    typeof key.paramsSha256 === 'string' && SHA.test(key.paramsSha256) &&
    typeof runId === 'string' && runId.length >= 1 && runId.length <= 128 &&
    Number.isInteger(windowDays) && windowDays >= 1 && windowDays <= 366;
}

/** In-process claims. Atomic within one process; use the PostgreSQL store when runs can happen in more than one. */
export function createMemoryDutyItemClaims(): DutyItemClaims {
  const claims = new Map<string, { at: number; runId: string }>();
  const at = (companyId: string, duty: string, id: string) => JSON.stringify([companyId, duty, id]);
  return {
    async recent(companyId, duty, windowDays, now) {
      const since = now.getTime() - windowDays * DAY_MS;
      const out = new Set<string>();
      for (const [k, when] of claims) {
        const [c, d, id] = JSON.parse(k) as [string, string, string];
        if (c === companyId && d === duty && when.at > since) out.add(id);
      }
      return out;
    },
    async claim(companyId, key, runId, windowDays, now) {
      if (!validKey(key, runId, windowDays)) return false;
      const k = at(companyId, key.duty, dutyItemId(key.sourceId, key.paramsSha256));
      const last = claims.get(k);
      if (last !== undefined && last.at > now.getTime() - windowDays * DAY_MS) return false;
      claims.set(k, { at: now.getTime(), runId });
      return true;
    },
    async release(companyId, key, runId) {
      const k = at(companyId, key.duty, dutyItemId(key.sourceId, key.paramsSha256));
      if (claims.get(k)?.runId === runId) claims.delete(k);
    },
  };
}

/**
 * PostgreSQL claims over public.workforce_duty_item_claims, inside a tenant transaction on the restricted role. The
 * window is measured on the database clock, so processes with different clocks agree; `now` is not used here.
 */
export function createPostgresDutyItemClaims(pool: TenantPool): DutyItemClaims {
  return {
    async recent(companyId, duty, windowDays) {
      if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 366) return new Set();
      return withTenant(pool, companyId, async (db) => {
        const { rows } = await db.query<{ source_id: string; params_sha256: string }>(
          `SELECT source_id, params_sha256 FROM public.workforce_duty_item_claims
            WHERE company_id = $1::uuid AND duty = $2 AND claimed_at > now() - make_interval(days => $3::int)`,
          [companyId, duty, windowDays]);
        return new Set(rows.map((r) => dutyItemId(r.source_id, r.params_sha256)));
      }, { appRole: 'desk_app' });
    },
    async claim(companyId, key, runId, windowDays) {
      if (!validKey(key, runId, windowDays)) return false;
      return withTenant(pool, companyId, async (db) => {
        const { rows } = await db.query(
          `INSERT INTO public.workforce_duty_item_claims (company_id, duty, source_id, params_sha256, run_id)
           VALUES ($1::uuid, $2, $3, $4, $5)
           ON CONFLICT (company_id, duty, source_id, params_sha256) DO UPDATE
             SET claimed_at = now(), run_id = EXCLUDED.run_id
             WHERE public.workforce_duty_item_claims.claimed_at <= now() - make_interval(days => $6::int)
           RETURNING 1 AS claimed`,
          [companyId, key.duty, key.sourceId, key.paramsSha256, runId, windowDays]);
        return rows.length === 1;
      }, { appRole: 'desk_app' });
    },
    async release(companyId, key, runId) {
      if (!validKey(key, runId, 1)) return;
      await withTenant(pool, companyId, async (db) => {
        await db.query(
          `DELETE FROM public.workforce_duty_item_claims
            WHERE company_id = $1::uuid AND duty = $2 AND source_id = $3 AND params_sha256 = $4 AND run_id = $5`,
          [companyId, key.duty, key.sourceId, key.paramsSha256, runId]);
      }, { appRole: 'desk_app' });
    },
  };
}
