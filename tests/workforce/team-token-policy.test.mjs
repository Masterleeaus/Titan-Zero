/**
 * The Agent Teams per-request token limits Jason approved on 20 December 2026 (#489) are written in
 * docs/WORKFORCE_MODEL_PROVIDER.md as rows for WORKFORCE_MODEL_DOMAIN_POLICY_JSON. This checks the documented rows are
 * exactly the approved values and that the runtime's own registry reader accepts them as written.
 * Run: node --test --experimental-transform-types tests/workforce/team-token-policy.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCommercialDomainRegistry } from '../../server/workforce/runtime/commercial-runtime-config.ts';
import { resolveFieldTokenPolicy } from '../../server/workforce/runtime/domain-token-policy.ts';

const DOC = new URL('../../docs/WORKFORCE_MODEL_PROVIDER.md', import.meta.url);

function documentedRows() {
  const text = readFileSync(DOC, 'utf8');
  const block = /<!-- agent-teams-token-policy:start -->\s*```json\n([\s\S]*?)```\s*<!-- agent-teams-token-policy:end -->/.exec(text);
  assert.ok(block, 'the doc holds the approved rows between its markers');
  return JSON.parse(block[1]);
}

const APPROVED = {
  sales: [2000, 300, 2300],
  'finance-admin': [1500, 250, 1750],
  operations: [6000, 600, 6600],
};

test('the documented team rows are exactly the approved limits, one per team draft scope', () => {
  const rows = documentedRows();
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['action', 'domain', 'field', 'maxInputTokens', 'maxOutputTokens', 'maxTotalTokens']);
    assert.equal(row.action, 'draft');
    assert.equal(row.field, 'response');
    assert.deepEqual([row.maxInputTokens, row.maxOutputTokens, row.maxTotalTokens], APPROVED[row.domain], row.domain);
  }
  assert.deepEqual(rows.map((r) => r.domain).sort(), Object.keys(APPROVED).sort());
});

test('the runtime registry reader accepts the documented rows and resolves each team limit', () => {
  const domain = readCommercialDomainRegistry({
    WORKFORCE_MODEL_DOMAIN_POLICY_REVISION: 'teams-2026-12-20',
    WORKFORCE_MODEL_DOMAIN_POLICY_JSON: JSON.stringify(documentedRows()),
  });
  assert.ok(domain, 'the registry reader accepts the rows as written');
  const identity = { companyId: '11111111-1111-4111-8111-111111111111', runId: 'run-1', callId: 'call-1' };
  for (const [team, [input, output, total]] of Object.entries(APPROVED)) {
    const policy = resolveFieldTokenPolicy({ ...identity, domain: team, action: 'draft', field: 'response' }, domain.registry, domain.revision, null, new Date());
    assert.deepEqual(policy, { maxInputTokens: input, maxOutputTokens: output, maxTotalTokens: total, revision: 'teams-2026-12-20' });
  }
  // A scope with no row stays unavailable: no team inherits another team's or the Assistant's limit.
  assert.equal(resolveFieldTokenPolicy({ ...identity, domain: 'assistant', action: 'draft', field: 'response' }, domain.registry, domain.revision, null, new Date()), null);
});
