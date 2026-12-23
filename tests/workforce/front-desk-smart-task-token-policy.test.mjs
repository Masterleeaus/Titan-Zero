/**
 * The Front Desk and Smart Task setup per-request token limits Jason approved on 22 December 2026 (#710)
 * are written in docs/WORKFORCE_MODEL_PROVIDER.md as rows for WORKFORCE_MODEL_DOMAIN_POLICY_JSON. This checks
 * the documented rows are exactly those values, that the runtime registry reader accepts them together with
 * the Assistant and team rows, and that the longest English request each caller can send fits.
 * Run: node --test --experimental-transform-types tests/workforce/front-desk-smart-task-token-policy.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCommercialDomainRegistry, SMART_TASK_OVERDUE_SETUP_SCOPE } from '../../server/workforce/runtime/commercial-runtime-config.ts';
import { conservativeInputTokens, resolveFieldTokenPolicy } from '../../server/workforce/runtime/domain-token-policy.ts';

const text = readFileSync(new URL('../../docs/WORKFORCE_MODEL_PROVIDER.md', import.meta.url), 'utf8');
const rowsBetween = marker => {
  const block = new RegExp(`<!-- ${marker}:start -->\\s*\`\`\`json\\n([\\s\\S]*?)\`\`\`\\s*<!-- ${marker}:end -->`).exec(text);
  assert.ok(block, `the doc holds rows between the ${marker} markers`);
  return JSON.parse(block[1]);
};
const assistantRows = () => JSON.parse(/WORKFORCE_MODEL_DOMAIN_POLICY_JSON=(\[.*\])/.exec(text)[1]);
const APPROVED = { front_desk: [2000, 256, 2256], smart_task: [1000, 48, 1048] };

test('the documented Front Desk and Smart Task setup rows are exactly the approved limits', () => {
  const rows = rowsBetween('front-desk-smart-task-token-policy');
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual([row.maxInputTokens, row.maxOutputTokens, row.maxTotalTokens], APPROVED[row.domain], row.domain);
  assert.deepEqual(rows.find(r => r.domain === 'front_desk'), { domain: 'front_desk', action: 'draft', field: 'response', maxInputTokens: 2000, maxOutputTokens: 256, maxTotalTokens: 2256 });
  const setup = rows.find(r => r.domain === 'smart_task');
  assert.deepEqual({ domain: setup.domain, action: setup.action, field: setup.field }, { ...SMART_TASK_OVERDUE_SETUP_SCOPE });
});

test('all documented rows together are one registry the runtime accepts, covering every live request kind', () => {
  const all = [...assistantRows(), ...rowsBetween('agent-teams-token-policy'), ...rowsBetween('front-desk-smart-task-token-policy')];
  const domain = readCommercialDomainRegistry({ WORKFORCE_MODEL_DOMAIN_POLICY_JSON: JSON.stringify(all), WORKFORCE_MODEL_DOMAIN_POLICY_REVISION: 'approved-2026-12-22' });
  assert.ok(domain, 'the registry reader accepts the combined rows');
  const scope = (d, a, f) => ({ companyId: '00000000-0000-4000-8000-000000000001', runId: 'r', callId: 'c', domain: d, action: a, field: f });
  const now = new Date('2027-01-01T00:00:00Z');
  const fd = resolveFieldTokenPolicy(scope('front_desk', 'draft', 'response'), domain.registry, domain.revision, null, now);
  assert.deepEqual([fd.maxInputTokens, fd.maxOutputTokens, fd.maxTotalTokens], APPROVED.front_desk);
  const st = resolveFieldTokenPolicy(scope('smart_task', 'setup', 'overdue_minimum'), domain.registry, domain.revision, null, now);
  assert.deepEqual([st.maxInputTokens, st.maxOutputTokens, st.maxTotalTokens], APPROVED.smart_task);
});

test('the longest English request each caller can send fits its limit', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const fdSystem = /system:'([^']*)'/.exec(read('../../server/infrastructure/front-desk/paid-dispatch.ts'))[1];
  assert.ok(conservativeInputTokens(fdSystem, 'a'.repeat(1000)) <= APPROVED.front_desk[0]);
  assert.ok(/maxOutputTokens:256/.test(read('../../server/infrastructure/front-desk/paid-dispatch.ts')));
  const setupFile = read('../../server/workforce/smart-tasks/overdue-configuration.ts');
  const stSystem = /system:'([^']*)'/.exec(setupFile)[1];
  assert.ok(conservativeInputTokens(stSystem, 'a'.repeat(256)) <= APPROVED.smart_task[0]);
  assert.ok(/maxOutputTokens:48/.test(setupFile));
});

test('the documented managed AI ceiling is A$20 Assistant and A$50 Agent Teams, and the runtime reads it', async () => {
  const { createCommercialRuntimeConfig } = await import('../../server/workforce/runtime/commercial-runtime-config.ts');
  const value = name => Number(new RegExp(`^${name}=(\\d+)$`, 'm').exec(text)?.[1]);
  assert.equal(value('WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS'), 20_000_000);
  assert.equal(value('WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS'), 50_000_000);
  const all = [...assistantRows(), ...rowsBetween('agent-teams-token-policy'), ...rowsBetween('front-desk-smart-task-token-policy')];
  const config = createCommercialRuntimeConfig({
    WORKFORCE_MODEL_ENABLED: 'true', WORKFORCE_MODEL_PRICE_CURRENCY: 'AUD', WORKFORCE_MODEL_PRICE_REVISION: 'approved-2026-12-22',
    WORKFORCE_MODEL_DOMAIN_POLICY_JSON: JSON.stringify(all), WORKFORCE_MODEL_DOMAIN_POLICY_REVISION: 'approved-2026-12-22',
    WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS: '20000000', WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS: '50000000',
  }, { connect: async () => { throw Error('no database in this check'); } });
  assert.deepEqual({ ...config.commercial.managedCeilings }, { assistant: 20_000_000, agent_team: 50_000_000 });
});

test('the documented A$ prices are the US list prices converted at A$1 = US$0.65, rounded up', () => {
  const value = name => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1];
  assert.equal(value('WORKFORCE_MODEL_PRICE_CURRENCY'), 'AUD');
  assert.match(value('WORKFORCE_MODEL_PRICE_REVISION'), /^[A-Za-z0-9._:-]+$/);
  const aud = usd => Math.ceil(usd / 0.65);
  assert.equal(Number(value('WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION')), aud(100000));
  assert.equal(Number(value('WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION')), aud(500000));
});
