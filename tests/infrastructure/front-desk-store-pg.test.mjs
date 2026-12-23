/**
 * Front Desk Postgres store: company admin queries run in the tenant (withTenant), the pre-tenant
 * pairing and AI lookups run on the owner pool. Fake pool and tenant runner, no database.
 *
 *   node --test --experimental-transform-types tests/infrastructure/front-desk-store-pg.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPostgresFrontDeskStore } from '../../server/infrastructure/front-desk/store-pg.ts';

const A = '11111111-1111-4111-8111-111111111111';

function harness() {
  const calls = [];
  const fake = (where) => ({
    async query(text, values) {
      calls.push({ where, text, values });
      return { rows: [], rowCount: 1 };
    },
  });
  const pool = { ...fake('owner'), async connect() { return { ...fake('owner'), release() {} }; } };
  const tenants = [];
  const inTenant = async (companyId, fn) => {
    tenants.push(companyId);
    return fn(fake(`tenant:${companyId}`));
  };
  return { calls, tenants, store: createPostgresFrontDeskStore({ pool, inTenant }) };
}

test('company admin queries run inside that company tenant', async () => {
  const { calls, tenants, store } = harness();
  await store.createConnection({ id: A, companyId: A, label: 'x', secretCiphertext: 'c', pairingCodeHash: 'a'.repeat(64), pairingExpiresAt: new Date(), createdBy: 'u' });
  await store.listConnections(A);
  await store.setPairingCode(A, A, 'b'.repeat(64), new Date());
  await store.revokeConnection(A, A);
  assert.deepEqual(tenants, [A, A, A, A]);
  // createConnection takes the company's site-limit lock and counts its sites before inserting (#707).
  assert.equal(calls.length, 6);
  for (const c of calls) {
    assert.equal(c.where, `tenant:${A}`);
    if (/pg_advisory_xact_lock/.test(c.text)) assert.deepEqual(c.values, [A]);
    else assert.match(c.text, /company_id/);
  }
});

test('pairing and AI lookups stay on the owner pool', async () => {
  const { calls, tenants, store } = harness();
  await store.claimPairing('a'.repeat(64), 'site1', () => true);
  await store.findActiveBySite('site1');
  await store.useNonce('site1', 'f'.repeat(32), new Date());
  await store.touch(A);
  assert.deepEqual(tenants, []);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((c) => c.where === 'owner'));
});

test('migration 0030 puts tzfd_site_connections behind the desk_app tenant policy', () => {
  const sql = readFileSync(new URL('../../migrations/0030_tzfd_site_connections.sql', import.meta.url), 'utf8');
  assert.match(sql, /ALTER TABLE tzfd_site_connections ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /CREATE POLICY tzfd_site_connections_tenant_boundary ON tzfd_site_connections\s+FOR ALL TO desk_app/);
  assert.match(sql, /WITH CHECK \(company_id = nullif\(current_setting\('app\.company_id', true\), ''\)::uuid\)/);
  // Owner-only nonces: never granted to the restricted role.
  assert.doesNotMatch(sql, /ON tzfd_request_nonces TO desk_app/);
});
