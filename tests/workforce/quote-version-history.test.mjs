// #1344: the quote follow-up card shows its saved minimums and restores one through the existing
// .../quote-follow-up/versions endpoints, with the same checks as the overdue invoice card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { QUOTE_TASK_PATH, QUOTE_VERSIONS_PATH, checkedQuoteVersions, checkedQuoteRestore } from '../../client/src/lib/quote-task-settings.ts';
import { checkedOverdueVersions, overdueRestorePayload } from '../../client/src/lib/overdue-version-history.ts';

const companyId = '11111111-1111-4111-8111-111111111111';
const current = { companyId, taskId: 'quote-follow-up', state: 'paused', revision: 4, version: '1.0.1', scheduleRegistered: false, timezone: null, at: '09:30', customerContact: false, rolloutEnabled: true, minimumCount: 5 };
const at = '2026-12-17T00:00:00.000Z', latest = { version: '1.0.1', minimumCount: 5, createdAt: at }, old = { version: '1.0.0', minimumCount: 1, createdAt: at };
const data = { companyId, taskId: 'quote-follow-up', revision: 4, currentVersion: '1.0.1', versions: [latest, old] };

test('the quote card reads its own versions path and only quote follow-up versions', () => {
  assert.equal(QUOTE_VERSIONS_PATH, QUOTE_TASK_PATH + '/versions');
  assert.deepEqual(checkedQuoteVersions({ data }, current), [latest, old]);
  assert.throws(() => checkedQuoteVersions({ data: { ...data, taskId: 'overdue-invoice-check' } }, current));
  assert.throws(() => checkedQuoteVersions({ data }, { ...current, taskId: 'overdue-invoice-check' }));
  // The overdue reader still refuses quote versions.
  assert.throws(() => checkedOverdueVersions({ data }, current));
  for (const patch of [{ revision: 5 }, { companyId: '22222222-2222-4222-8222-222222222222' }, { versions: [old, latest] }])
    assert.throws(() => checkedQuoteVersions({ data: { ...data, ...patch } }, current));
});

test('a restore is the next revision with the chosen minimum, the schedule still off', () => {
  assert.deepEqual(overdueRestorePayload(old, current, current), { version: '1.0.0', expectedRevision: 4, confirmed: true });
  const restored = { ...current, minimumCount: 1, version: '1.0.2', revision: 5 };
  assert.deepEqual(checkedQuoteRestore({ data: restored }, current, old), restored);
  for (const patch of [{ taskId: 'overdue-invoice-check', at: '09:00' }, { minimumCount: 5 }, { state: 'active', scheduleRegistered: true }, { revision: 6 }])
    assert.throws(() => checkedQuoteRestore({ data: { ...restored, ...patch } }, current, old));
});

test('the card offers restore only while paused or draft, behind a confirm that rechecks the settings', () => {
  const card = readFileSync(new URL('../../client/src/components/settings/QuoteFollowUpSettings.tsx', import.meta.url), 'utf8');
  assert.match(card, /apiRequest\("GET", QUOTE_VERSIONS_PATH, undefined, scope\)/);
  assert.match(card, /apiRequest\("PUT", QUOTE_VERSIONS_PATH, body, scope\)/);
  assert.match(card, /const fresh = await read\(\);\s*const body = overdueRestorePayload\(restore\.selected, restore\.confirmed, fresh\);/);
  assert.match(card, /disabled=\{locked \|\| !\["draft", "paused"\]\.includes\(current\.state\)\}/);
  assert.match(card, /JSON\.stringify\(current\) !== JSON\.stringify\(restore\.confirmed\)/);
});
