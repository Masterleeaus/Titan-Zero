// #489 / #1218: durable per-source claims for Agent Team duty drafts (migration 0084), on real PostgreSQL with the
// restricted desk_app role and row-level security. Skipped unless TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';
import { createPostgresDutyItemClaims, dutyItemId } from '../../server/workforce/runtime/duty-item-claims.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const DUTY = 'quiet-quote-follow-up';
const now = new Date();

test('duty item claims are atomic, tenant scoped, windowed and never silently dropped', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 8 });
  try {
    await db.connect();
    await ensureRestrictedRole(db);
    await db.query(readMigration('0084_workforce_duty_item_claims'));
    const claims = createPostgresDutyItemClaims(pool);
    const key = { duty: DUTY, sourceId: 'quote-1', paramsSha256: HASH };

    // Concurrent runs: exactly one takes the claim.
    const raced = await Promise.all(Array.from({ length: 6 }, (_, i) => claims.claim(A, key, `run-${i}`, 7, now)));
    assert.equal(raced.filter(Boolean).length, 1);
    assert.deepEqual([...(await claims.recent(A, DUTY, 7, now))], [dutyItemId('quote-1', HASH)]);

    // Same wording, different source; same source, changed payload: both separate items.
    assert.equal(await claims.claim(A, { ...key, sourceId: 'quote-2' }, 'run-x', 7, now), true);
    assert.equal(await claims.claim(A, { ...key, paramsSha256: OTHER }, 'run-y', 7, now), true);

    // Another company neither sees nor blocks company A's claims.
    assert.equal((await claims.recent(B, DUTY, 7, now)).size, 0);
    assert.equal(await claims.claim(B, key, 'run-b', 7, now), true);
    const visibleToB = await pool.connect();
    try {
      await visibleToB.query('BEGIN');
      await visibleToB.query('SET LOCAL ROLE desk_app');
      await visibleToB.query("SELECT set_config('app.company_id', $1, true)", [B]);
      const { rows } = await visibleToB.query('SELECT company_id::text FROM public.workforce_duty_item_claims');
      assert.deepEqual([...new Set(rows.map((r) => r.company_id))], [B]);
      await assert.rejects(visibleToB.query(
        "INSERT INTO public.workforce_duty_item_claims(company_id,duty,source_id,params_sha256,run_id) VALUES($1,$2,'q','" + HASH + "','r')",
        [A, DUTY]));
    } finally {
      await visibleToB.query('ROLLBACK').catch(() => {});
      visibleToB.release();
    }

    // Past the window the item may be claimed again, once.
    await db.query("UPDATE public.workforce_duty_item_claims SET claimed_at = now() - interval '8 days' WHERE company_id = $1 AND source_id = 'quote-1' AND params_sha256 = $2", [A, HASH]);
    assert.equal((await claims.recent(A, DUTY, 7, now)).has(dutyItemId('quote-1', HASH)), false);
    const again = await Promise.all([claims.claim(A, key, 'run-z1', 7, now), claims.claim(A, key, 'run-z2', 7, now)]);
    assert.equal(again.filter(Boolean).length, 1);

    // A run gives back only its own claim.
    const freed = { ...key, sourceId: 'quote-9' };
    assert.equal(await claims.claim(A, freed, 'run-owner', 7, now), true);
    await claims.release(A, freed, 'run-other');
    assert.equal(await claims.claim(A, freed, 'run-third', 7, now), false, 'another run cannot release it');
    await claims.release(A, freed, 'run-owner');
    assert.equal(await claims.claim(A, freed, 'run-third', 7, now), true, 'released by its own run, it can be claimed again');

    // Bad input is refused without a write; an unknown duty is refused by the table.
    assert.equal(await claims.claim(A, { ...key, paramsSha256: 'nope' }, 'run', 7, now), false);
    await assert.rejects(db.query("INSERT INTO public.workforce_duty_item_claims(company_id,duty,source_id,params_sha256,run_id) VALUES($1,'other','q',$2,'r')", [A, HASH]));

    // The down migration refuses while claims exist.
    await assert.rejects(db.query(readMigration('0084_workforce_duty_item_claims', 'down')), /0084 down refused/);
  } finally {
    await pool.end().catch(() => {});
    await db.end().catch(() => {});
    await scratch.drop?.();
  }
});
