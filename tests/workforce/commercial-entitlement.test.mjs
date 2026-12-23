import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMERCIAL_GRANT_SQL, createCommercialEntitlementReader, decodeCommercialGrant, managedMonthlyAllowanceAudMicros, usableCommercialGrant, commercialGrantAllowsVoice } from '../../server/workforce/runtime/commercial-entitlement.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-19T00:00:00Z');
const meta = { catalogue_version: '2026-12-19', tier: 'assistant', funding: 'managed', origin: 'plugin', currency: 'AUD' };
const row = (overrides = {}, fields = {}) => ({ company_id: A, subscription_id: 'sub-1', plan_id: 'plan-1', features: { titan_zero_commercial: { ...meta, ...overrides } }, ...fields });

test('managed allowances are single business totals; BYOK receives no managed allowance', () => {
  const assistant = decodeCommercialGrant(A, [row()]);
  assert.equal(assistant?.tier, 'assistant');
  assert.equal(assistant?.origin, 'plugin');
  assert.equal(managedMonthlyAllowanceAudMicros(assistant), 0);
  const approved = { assistant: 20_000_000, agent_team: 50_000_000 }; // fixtures only
  assert.equal(managedMonthlyAllowanceAudMicros(assistant, approved), 20_000_000);
  assert.equal(managedMonthlyAllowanceAudMicros(assistant, { assistant: -1 }), 0);
  assert.equal(managedMonthlyAllowanceAudMicros(assistant, { assistant: 20_000_001 }), 0);
  assert.equal(managedMonthlyAllowanceAudMicros(decodeCommercialGrant(A, [row({ tier: 'agent_team' })]), { agent_team: 50_000_001 }), 0);
  assert.equal(managedMonthlyAllowanceAudMicros(decodeCommercialGrant(A, [row({ tier: 'agent_team' })]), approved), 50_000_000);
  assert.equal(managedMonthlyAllowanceAudMicros(decodeCommercialGrant(A, [row({ tier: 'agent_team', funding: 'byok' })]), approved), 0);
  assert.equal(managedMonthlyAllowanceAudMicros(null), 0);
  assert.ok(Object.isFrozen(assistant));
});

test('unknown, missing, cross-company, legacy and ambiguous grants fail closed', () => {
  for (const input of [
    [], null, [row(), row()], [row({}, { company_id: B })],
    [row({}, { features: { pro: true } })], [row({ tier: 'pro' })],
    [row({ funding: 'automatic' })], [row({ origin: undefined })],
    [row({ currency: 'USD' })], [row({ catalogue_version: 'old' })],
    [row({}, { subscription_id: '' })],
  ]) assert.equal(decodeCommercialGrant(A, input), null);
  assert.equal(decodeCommercialGrant('invalid', [row()]), null);
});

test('reader requires current company-bound subscription and fails closed on database errors', async () => {
  let calls = 0;
  const reader = createCommercialEntitlementReader({ now: () => now, db: { async query(sql, values) {
    calls++;
    assert.equal(sql, COMMERCIAL_GRANT_SQL);
    assert.match(sql, /s\.company_id=m\.company_id/);
    assert.match(sql, /s\.current_period_start <= \$2/);
    assert.match(sql, /s\.current_period_end > \$2/);
    assert.match(sql, /LIMIT 2/);
    assert.deepEqual(values, [A, now]);
    return { rows: [row()] };
  } } });
  assert.equal((await reader.resolve(A))?.companyId, A);
  assert.equal(await reader.resolve('invalid'), null);
  assert.equal(calls, 1);
  const broken = createCommercialEntitlementReader({ db: { async query() { throw Error('database unavailable'); } } });
  assert.equal(await broken.resolve(A), null);
});

test('one plan covers the app and Front Desk; plugin-bought plans never get voice or phone', () => {
  const grant = (origin, funding) => decodeCommercialGrant(A, [row({ origin, funding })]);
  assert.equal(usableCommercialGrant(grant('native', 'managed')), true);
  assert.equal(usableCommercialGrant(grant('native', 'byok')), true);
  assert.equal(usableCommercialGrant(grant('plugin', 'byok')), true);
  assert.equal(usableCommercialGrant(grant('plugin', 'managed')), false, 'plugin checkout sells BYOK only');
  assert.equal(usableCommercialGrant(null), false);
  assert.equal(commercialGrantAllowsVoice(grant('native', 'managed')), true);
  assert.equal(commercialGrantAllowsVoice(grant('native', 'byok')), true);
  assert.equal(commercialGrantAllowsVoice(grant('plugin', 'byok')), false);
  assert.equal(commercialGrantAllowsVoice(grant('plugin', 'managed')), false);
  assert.equal(commercialGrantAllowsVoice(null), false);
});
