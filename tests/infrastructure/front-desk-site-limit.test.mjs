// #707: a business connects at most 3 WordPress sites on Assistant and 10 on Agent Teams (Jason, 23 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SITE_LIMITS, siteLimitFor } from '../../server/infrastructure/front-desk/site-limit.ts';
import { createFrontDeskService } from '../../server/infrastructure/front-desk/service.ts';
import { createPostgresFrontDeskStore } from '../../server/infrastructure/front-desk/store-pg.ts';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const grant = (tier) => ({ companyId: COMPANY, subscriptionId: 'sub', planId: 'plan', tier, funding: 'managed', origin: 'native', currency: 'AUD', catalogueVersion: '2026-12-19' });

test('the limit follows the live plan tier, whichever way it was bought', () => {
  assert.deepEqual({ ...SITE_LIMITS }, { free: 1, assistant: 3, agent_team: 10 });
  assert.equal(siteLimitFor(null), 1, 'one site before a plan, to pair the site being bought for');
  assert.equal(siteLimitFor(grant('assistant')), 3);
  assert.equal(siteLimitFor(grant('agent_team')), 10);
  assert.equal(siteLimitFor({ ...grant('agent_team'), origin: 'plugin', funding: 'byok' }), 10);
});

function fakeStore() {
  const rows = [];
  return {
    rows,
    async createConnection(r) {
      if (rows.filter((x) => x.companyId === r.companyId && x.status !== 'revoked').length >= r.maxSites) return false;
      rows.push({ ...r, status: 'pending' });
      return true;
    },
  };
}
const crypto = { encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) };

test('the service refuses a new site at the limit and makes no secret or code for it', async () => {
  const store = fakeStore();
  const service = createFrontDeskService({ store, crypto, model: null, meter: null, featureEndpoint: 'https://titanzero.pro/api/tzfd/v1/ai' });
  for (let i = 0; i < 3; i++) assert.equal((await service.createConnection(COMPANY, 'u', `s${i}`, 3)).limitReached, false);
  const refused = await service.createConnection(COMPANY, 'u', 'fourth', 3);
  assert.deepEqual(refused, { limitReached: true, limit: 3 });
  assert.equal(store.rows.length, 3);
  store.rows[0].status = 'revoked';
  assert.equal((await service.createConnection(COMPANY, 'u', 'after disconnect', 3)).limitReached, false, 'a disconnected site frees a place');
  assert.deepEqual(await service.createConnection(COMPANY, 'u', 'bad', 0), { limitReached: true, limit: 0 });
});

test('the Postgres store counts and inserts under one company lock, ignoring disconnected sites', async () => {
  const calls = [];
  let count = 2;
  const store = createPostgresFrontDeskStore({
    pool: { query: async () => ({ rows: [] }), connect: async () => { throw new Error('unused'); } },
    inTenant: async (companyId, fn) => fn({ query: async (text, values) => { calls.push({ text, values }); return /count\(\*\)/.test(text) ? { rows: [{ n: count }] } : { rows: [], rowCount: 1 }; } }),
  });
  const row = { id: '22222222-2222-4222-8222-222222222222', companyId: COMPANY, label: 'x', secretCiphertext: 'c', pairingCodeHash: 'a'.repeat(64), pairingExpiresAt: new Date(), createdBy: 'u' };
  assert.equal(await store.createConnection({ ...row, maxSites: 3 }), true);
  assert.match(calls[0].text, /pg_advisory_xact_lock/);
  assert.match(calls[1].text, /status <> 'revoked'/);
  assert.match(calls[2].text, /INSERT INTO tzfd_site_connections/);
  calls.length = 0; count = 3;
  assert.equal(await store.createConnection({ ...row, maxSites: 3 }), false);
  assert.equal(calls.some((c) => /INSERT/.test(c.text)), false);
});

test('the admin route passes the plan limit and answers 409 site_limit; Settings explains it', () => {
  const routes = readFileSync(new URL('../../server/routes/core/front-desk-routes.ts', import.meta.url), 'utf8');
  assert.match(routes, /const limit = siteLimitFor\(await commercialGrants\.resolve\(companyId\)\);/);
  assert.match(routes, /if \(created\.limitReached\) return res\.status\(409\)\.json\(\{ error: "site_limit", limit: created\.limit \}\);/);
  const ui = readFileSync(new URL('../../client/src/components/settings/FrontDeskConnections.tsx', import.meta.url), 'utf8');
  assert.match(ui, /error\.message === "site_limit"/);
});
