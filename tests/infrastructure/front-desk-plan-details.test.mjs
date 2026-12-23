// #1014: paid plan details in the signed tzfd-entitlements/1 reply, in the keys the plugin already reads
// (plugin includes/class-tzsem-plan-summary.php): key_mode, renews_at, addons, usage, usage_period.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createFrontDeskService} from '../../server/infrastructure/front-desk/service.ts';
import {createPlanDetailsReader, managedCeilingsFromEnv, MONTH_USAGE_SQL, SUBSCRIPTION_RENEWAL_SQL} from '../../server/infrastructure/front-desk/plan-details.ts';
import {ENTITLEMENTS_CONTRACT, PAIRING_CONTRACT, entitlementsBody} from '../../server/infrastructure/front-desk/contract.ts';

const COMPANY = '00000000-0000-4000-8000-000000000001';
const SITE = 'a'.repeat(32);
const hex = (n) => randomBytes(n).toString('hex');
const grant = (funding = 'managed', tier = 'assistant', origin = 'plugin') => ({companyId: COMPANY, tier, origin, funding, currency: 'AUD', catalogueVersion: '2026-12-19', subscriptionId: 'sub-1', planId: 'plan'});
const NOW = new Date('2026-12-23T05:00:00Z');

test('details go only on a paid reply, after the three keys the plugin checks, and cannot replace them', () => {
  const details = {key_mode: 'managed', addons: [], usage: [], usage_period: '2026-12', plan_level: 'agent_team', site: 'other', contract: 'x'};
  const paid = JSON.parse(entitlementsBody(SITE, 'assistant', details));
  assert.deepEqual(Object.keys(paid).slice(0, 3), ['contract', 'site', 'plan_level']);
  assert.equal(paid.contract, ENTITLEMENTS_CONTRACT); assert.equal(paid.site, SITE); assert.equal(paid.plan_level, 'assistant');
  assert.equal(paid.key_mode, 'managed');
  assert.deepEqual(JSON.parse(entitlementsBody(SITE, 'free', details)), {contract: ENTITLEMENTS_CONTRACT, site: SITE, plan_level: 'free'});
  assert.deepEqual(JSON.parse(entitlementsBody(SITE, 'assistant')), {contract: ENTITLEMENTS_CONTRACT, site: SITE, plan_level: 'assistant'});
});

function reader({sub = {current_period_end: new Date('2027-01-20T00:00:00Z'), cancel_at_period_end: false, status: 'active'}, totals = {managed_micros: '1234567', aud_micros: '1500000', tokens: '42000'}, budget = null, ceilings = {assistant: 20_000_000, agent_team: 50_000_000}} = {}) {
  const calls = [];
  const read = createPlanDetailsReader({
    owner: {query: async (sql, values) => { calls.push({where: 'owner', sql, values}); return {rows: sub ? [sub] : []}; }},
    inTenant: async (companyId, fn) => fn({query: async (sql, values) => {
      calls.push({where: `tenant:${companyId}`, sql, values});
      if (/company_ai_monthly_budgets/.test(sql)) return {rows: budget ? [{company_id: companyId, ...budget}] : []};
      return {rows: [totals]};
    }}),
    managedCeilings: ceilings, now: () => NOW,
  });
  return {read, calls};
}

test('a managed plan shows Titan-managed AI in A$ cents against its ceiling, the renewal date and no add-ons', async () => {
  const {read, calls} = reader();
  const d = await read(COMPANY, grant('managed'));
  assert.deepEqual(d, {
    key_mode: 'managed', renews_at: Date.parse('2027-01-20T00:00:00Z') / 1000, addons: [],
    usage: [{label: 'Titan-managed AI (A$ cents)', used: 124, limit: 2000}], usage_period: '2026-12',
  });
  assert.equal(calls[0].sql, SUBSCRIPTION_RENEWAL_SQL); assert.deepEqual(calls[0].values, ['sub-1', COMPANY]);
  assert.equal(calls[1].sql, MONTH_USAGE_SQL); assert.deepEqual(calls[1].values, [COMPANY, '2026-12-01', '2026-12-23']);
  assert.equal(calls[1].where, `tenant:${COMPANY}`);
  assert.equal((await read(COMPANY, grant('managed', 'agent_team'))).usage[0].limit, 5000);
});

test('an own-key plan has no managed line; the owner\'s own monthly limits show when set', async () => {
  const {read} = reader({budget: {monthly_tokens: '100000', monthly_aud_micros: '30000000', revision: 1}});
  const d = await read(COMPANY, grant('byok'));
  assert.equal(d.key_mode, 'own_key');
  assert.deepEqual(d.usage, [
    {label: 'Your monthly AI limit (A$ cents)', used: 150, limit: 3000},
    {label: 'Your monthly AI limit (tokens)', used: 42000, limit: 100000},
  ]);
});

test('no renewal date when the plan is cancelling, lapsed or has no period; no managed line without a ceiling', async () => {
  for (const sub of [{current_period_end: new Date('2027-01-20T00:00:00Z'), cancel_at_period_end: true, status: 'active'},
    {current_period_end: new Date('2027-01-20T00:00:00Z'), cancel_at_period_end: false, status: 'past_due'},
    {current_period_end: new Date('2026-12-01T00:00:00Z'), cancel_at_period_end: false, status: 'active'}, null]) {
    const d = await reader({sub}).read(COMPANY, grant());
    assert.equal('renews_at' in d, false);
  }
  assert.deepEqual((await reader({ceilings: {}}).read(COMPANY, grant())).usage, []);
  assert.deepEqual((await reader({ceilings: {assistant: 30_000_000}}).read(COMPANY, grant())).usage, [], 'a ceiling above the approved A$20 is not shown, as the runtime does not use it');
});

test('bad totals, a foreign grant or no grant give no details rather than a guess', async () => {
  assert.equal(await reader({totals: {managed_micros: '-1', aud_micros: '0', tokens: '0'}}).read(COMPANY, grant()), null);
  assert.equal(await reader().read(COMPANY, {...grant(), companyId: '00000000-0000-4000-8000-000000000002'}), null);
  assert.equal(await reader().read(COMPANY, null), null);
  assert.equal(await reader().read('not-a-uuid', grant()), null);
});

test('managed ceilings come from the same two settings the priced runtime reads', () => {
  assert.deepEqual(managedCeilingsFromEnv({WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS: '20000000', WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS: '50000000'}), {assistant: 20000000, agent_team: 50000000});
  assert.deepEqual(managedCeilingsFromEnv({WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS: 'x'}), {});
});

function memoryStore() {
  const rows = new Map(), nonces = new Set();
  return {
    async createConnection(r) { rows.set(r.id, {...r, status: 'pending', siteId: null}); },
    async claimPairing(h, site, prepare) {
      const r = [...rows.values()].find((x) => x.pairingCodeHash === h);
      if (!r || !prepare({id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext})) return {ok: false, reason: 'unknown_code'};
      r.status = 'active'; r.siteId = site; r.pairingRevision = '1767225601';
      return {ok: true, connection: {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext, pairingRevision: r.pairingRevision}};
    },
    async findActiveBySite(site) { const r = [...rows.values()].find((x) => x.status === 'active' && x.siteId === site); return r ? {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext, pairingRevision: r.pairingRevision} : null; },
    async useNonce(site, n) { const k = `${site}:${n}`; if (nonces.has(k)) return false; nonces.add(k); return true; },
    async touch() {},
  };
}

async function signedPlan({planDetails, paid = grant('byok')} = {}) {
  const service = createFrontDeskService({
    store: memoryStore(), paidAccess: async () => paid, planDetails,
    crypto: {encrypt: (x) => `enc:${x}`, decrypt: (x) => x.slice(4)}, model: null, featureEndpoint: 'https://titanzero.pro/api/tzfd/v1/ai',
  });
  const c = await service.createConnection(COMPANY, 'u', 'Site');
  assert.equal((await service.pair(JSON.stringify({contract: PAIRING_CONTRACT, site: SITE, nonce: hex(16), code: c.pairingCode}), {})).status, 200);
  const answer = await service.entitlements({Authorization: `Bearer ${c.siteSecret}`, 'X-TZFD-Contract': ENTITLEMENTS_CONTRACT, 'X-TZFD-Site': SITE, 'X-TZFD-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-TZFD-Nonce': hex(16)});
  return answer;
}

test('the signed plan reply carries the details for a paid site, under the plugin\'s 4096-byte limit', async () => {
  const details = {key_mode: 'own_key', renews_at: 1800000000, addons: [], usage: [{label: 'Your monthly AI limit (tokens)', used: 1, limit: 2}], usage_period: '2026-12'};
  const answer = await signedPlan({planDetails: async (companyId, g) => { assert.equal(companyId, COMPANY); assert.equal(g.subscriptionId, 'sub-1'); return details; }});
  assert.equal(answer.status, 200);
  const body = JSON.parse(answer.body);
  assert.equal(body.plan_level, 'assistant');
  assert.deepEqual({key_mode: body.key_mode, renews_at: body.renews_at, addons: body.addons, usage: body.usage, usage_period: body.usage_period}, details);
  assert.ok(Buffer.byteLength(answer.body) < 4096);
  assert.match(answer.headers['X-TZFD-Signature'], /^sha256=[0-9a-f]{64}$/);
});

test('a details failure keeps the plan level; a Free site gets no details and no details lookup', async () => {
  const failed = await signedPlan({planDetails: async () => { throw new Error('down'); }});
  assert.equal(failed.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(failed.body)), ['contract', 'site', 'plan_level']);
  let asked = false;
  const free = await signedPlan({paid: null, planDetails: async () => { asked = true; return {key_mode: 'managed'}; }});
  assert.equal(JSON.parse(free.body).plan_level, 'free');
  assert.equal(asked, false);
});
