/** Postgres store for Front Desk site connections (migrations/0030_tzfd_site_connections.sql).
 * Admin reads and writes run inside the tenant (withTenant: restricted role, app.company_id set,
 * row-level security) and also filter by company_id. The pairing and AI paths find a row by code
 * hash or site id before the company is known, so they run on the owner pool (`pool`).
 */
import type {ActiveConnection, PendingConnection, ClaimResult, ConnectionSummary, FrontDeskPlanStore, FrontDeskStore} from './service.ts';

export interface PgClient {
 query(text: string, values?: unknown[]): Promise<{rows: any[]; rowCount?: number | null}>;
 release(err?: unknown): void;
}
export interface PgPool {
 query(text: string, values?: unknown[]): Promise<{rows: any[]; rowCount?: number | null}>;
 connect(): Promise<PgClient>;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);

/** Runs fn inside the company's tenant transaction. The route binds this to withTenant(pool, companyId, fn). */
export type InTenant = <T>(companyId: string, fn: (client: PgQuery) => Promise<T>) => Promise<T>;
export interface PgQuery {
 query(text: string, values?: unknown[]): Promise<{rows: any[]; rowCount?: number | null}>;
}

export function createPostgresFrontDeskStore({pool, inTenant}: {pool: PgPool; inTenant: InTenant}): FrontDeskStore {
 return {
  async createConnection(row) {
   return inTenant(row.companyId, async (db) => {
    // One company at a time, so two admins adding sites together can't pass the plan's site limit (#707).
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 712))`, [row.companyId]);
    const used = await db.query(
     `SELECT count(*)::int AS n FROM tzfd_site_connections WHERE company_id = $1::uuid AND status <> 'revoked'`,
     [row.companyId],
    );
    if (Number(used.rows[0]?.n ?? Number.POSITIVE_INFINITY) >= row.maxSites) return false;
    await db.query(
     `INSERT INTO tzfd_site_connections (id, company_id, label, secret_ciphertext, status, pairing_code_hash, pairing_expires_at, created_by)
      VALUES ($1, $2::uuid, $3, $4, 'pending', $5, $6, $7)`,
     [row.id, row.companyId, row.label, row.secretCiphertext, row.pairingCodeHash, row.pairingExpiresAt, row.createdBy],
    );
    return true;
   });
  },

  async listConnections(companyId) {
   const res = await inTenant(companyId, (db) => db.query(
    `SELECT id::text, label, status, site_id, created_at, paired_at, last_used_at,
            CASE WHEN pairing_expires_at > now() THEN pairing_expires_at END AS pairing_expires_at
     FROM tzfd_site_connections WHERE company_id = $1::uuid ORDER BY created_at DESC LIMIT 100`,
    [companyId],
   ));
   return res.rows.map((r): ConnectionSummary => ({
    id: r.id, label: r.label, status: r.status, siteId: r.site_id ?? null,
    createdAt: iso(r.created_at) ?? '', pairedAt: iso(r.paired_at), lastUsedAt: iso(r.last_used_at), pairingExpiresAt: iso(r.pairing_expires_at),
   }));
  },

  async setPairingCode(companyId, id, codeHash, expiresAt) {
   const res = await inTenant(companyId, (db) => db.query(
    `UPDATE tzfd_site_connections SET pairing_code_hash = $3, pairing_expires_at = $4
     WHERE company_id = $1::uuid AND id = $2::uuid AND status <> 'revoked'`,
    [companyId, id, codeHash, expiresAt],
   ));
   return (res.rowCount ?? 0) === 1;
  },

  async revokeConnection(companyId, id) {
   const res = await inTenant(companyId, (db) => db.query(
    `UPDATE tzfd_site_connections SET status = 'revoked', revoked_at = now(), pairing_code_hash = NULL, pairing_expires_at = NULL
     WHERE company_id = $1::uuid AND id = $2::uuid AND status <> 'revoked'`,
    [companyId, id],
   ));
   return (res.rowCount ?? 0) === 1;
  },

  async claimPairing(codeHash, siteId, prepare): Promise<ClaimResult> {
   const client = await pool.connect();
   try {
    await client.query('BEGIN');
    const found = await client.query(
     `SELECT id::text, company_id::text AS company_id, secret_ciphertext, site_id FROM tzfd_site_connections
      WHERE pairing_code_hash = $1 AND pairing_expires_at > now() AND status <> 'revoked' FOR UPDATE`,
     [codeHash],
    );
    const row = found.rows[0];
    if (!row) {
     await client.query('ROLLBACK');
     return {ok: false, reason: 'unknown_code'};
    }
    if (row.site_id && row.site_id !== siteId) {
     await client.query('ROLLBACK');
     return {ok: false, reason: 'site_mismatch'};
    }
    const holder = await client.query(
     `SELECT id::text, company_id::text AS company_id FROM tzfd_site_connections
      WHERE site_id = $1 AND status = 'active' AND id <> $2::uuid FOR UPDATE`,
     [siteId, row.id],
    );
    if (holder.rows.some(other => other.company_id !== row.company_id)) {
     await client.query('ROLLBACK');
     return {ok: false, reason: 'site_in_use'};
    }
    const connection: PendingConnection = {id: row.id, companyId: row.company_id, secretCiphertext: row.secret_ciphertext};
    // Both the claimant and current holder are locked. The caller must be able
    // to form a valid signed reply before any active site or code changes.
    if (prepare(connection) !== true) {
     await client.query('ROLLBACK');
     return {ok: false, reason: 'unavailable'};
    }
    for (const other of holder.rows) {
     // Same company re-connecting the same site: the newer connection replaces the older one.
     await client.query(`UPDATE tzfd_site_connections SET status = 'revoked', revoked_at = now() WHERE id = $1::uuid`, [other.id]);
    }
    const paired = await client.query(
     `UPDATE tzfd_site_connections
      SET site_id = $2, status = 'active', paired_at = GREATEST(clock_timestamp(),paired_at+interval '1 microsecond'), pairing_code_hash = NULL, pairing_expires_at = NULL
      WHERE id = $1::uuid RETURNING extract(epoch from paired_at)::text AS pairing_revision`,
     [row.id, siteId],
    );
    if(paired.rows.length!==1 || typeof paired.rows[0].pairing_revision!=='string')throw Error('Pairing revision unavailable');
    await client.query('COMMIT');
    return {ok: true, connection: {...connection,pairingRevision:paired.rows[0].pairing_revision}};
   } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
   } finally {
    client.release();
   }
  },

  async findActiveBySite(siteId): Promise<ActiveConnection | null> {
   const res = await pool.query(
    `SELECT id::text, company_id::text AS company_id, secret_ciphertext,extract(epoch from paired_at)::text AS pairing_revision FROM tzfd_site_connections
     WHERE site_id = $1 AND status = 'active' AND paired_at IS NOT NULL LIMIT 2`,
    [siteId],
   );
   const r = res.rows[0];
   return res.rows.length===1 && typeof r.pairing_revision==='string' ? {id: r.id, companyId: r.company_id, secretCiphertext: r.secret_ciphertext,pairingRevision:r.pairing_revision} : null;
  },

  async useNonce(siteId, nonce, expiresAt) {
   await pool.query('DELETE FROM tzfd_request_nonces WHERE expires_at <= now()');
   const res = await pool.query(
    `INSERT INTO tzfd_request_nonces (site_id, nonce, expires_at) VALUES ($1, $2, $3)
     ON CONFLICT (site_id, nonce) DO NOTHING RETURNING nonce`,
    [siteId, nonce, expiresAt],
   );
   return res.rows.length === 1;
  },

  async touch(id) {
   await pool.query(`UPDATE tzfd_site_connections SET last_used_at = now() WHERE id = $1::uuid`, [id]);
  },
 };
}

/** Owner-pool store for Front Desk plan levels (migrations/0038_tzfd_company_plans.sql). Platform admin and plan check only. */
export function createPostgresFrontDeskPlanStore({pool}: {pool: PgQuery}): FrontDeskPlanStore {
 return {
  async planLevel(companyId) {
   const res = await pool.query(`SELECT plan_level FROM tzfd_company_plans WHERE company_id = $1::uuid`, [companyId]);
   const level = res.rows[0]?.plan_level;
   return typeof level === 'string' ? level : null;
  },
  async setPlanLevel(companyId, level, updatedBy) {
   await pool.query(
    `INSERT INTO tzfd_company_plans (company_id, plan_level, updated_by, updated_at) VALUES ($1::uuid, $2, $3, now())
     ON CONFLICT (company_id) DO UPDATE SET plan_level = EXCLUDED.plan_level, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [companyId, level, updatedBy],
   );
  },
 };
}
