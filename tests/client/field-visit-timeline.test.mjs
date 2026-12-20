import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildFieldVisitTimeline} from '../../client/src/lib/field-visit-timeline.ts';

const blank = {scheduledStart:null, scheduledEnd:null, arrivedAt:null, completedAt:null};
const at = '2026-12-19T00:00:00.000Z';
test('planned schedule is not actual work; missing records are not fabricated', () => {
  assert.deepEqual(buildFieldVisitTimeline(blank), []);
  assert.deepEqual(buildFieldVisitTimeline({...blank, scheduledStart:at, scheduledEnd:'2026-12-19T02:00:00Z'}), [
    {kind:'scheduled', label:'Scheduled', at, end:'2026-12-19T02:00:00.000Z', evidence:'planned'}
  ]);
});
test('early arrival and offset timestamps sort by actual instant, not string', () => {
  const rows = buildFieldVisitTimeline({scheduledStart:'2026-12-19T11:00:00+11:00', scheduledEnd:'2026-12-19T12:00:00+11:00', arrivedAt:'2026-12-18T23:55:00Z', completedAt:'2026-12-19T00:40:00Z'});
  assert.deepEqual(rows.map(r=>r.kind), ['arrived','scheduled','completed']);
  assert.deepEqual(rows.map(r=>r.evidence), ['recorded','planned','recorded']);
  assert.equal(rows[1].at, at);
});
test('equal timestamps remain in deterministic lifecycle order', () => {
  assert.deepEqual(buildFieldVisitTimeline({...blank, scheduledStart:at, arrivedAt:at, completedAt:at}).map(r=>r.kind), ['scheduled','arrived','completed']);
});
test('invalid dates and reversed ranges never become fabricated events', () => {
  for (const bad of ['not a date','2026-02-30T08:00:00Z','2026-12-19T12:00:00','2026-12-19','2026-12-19T00:00:99Z','2026-12-19T24:00:00Z','2026-12-19T24:00:00+11:00']) {
    assert.deepEqual(buildFieldVisitTimeline({...blank, arrivedAt:bad}), []);
  }
  assert.equal(buildFieldVisitTimeline({...blank, scheduledStart:at, scheduledEnd:'2026-12-18T23:00:00Z'})[0].end, null);
});
test('assigned visit page consumes canonical timeline, without a new fetch or writer', () => {
  const source = readFileSync(new URL('../../client/src/pages/AssignedVisitsPage.tsx', import.meta.url), 'utf8');
  assert.match(source, /buildFieldVisitTimeline\(row\)/);
  assert.match(source, /<time dateTime=\{event\.at\}/);
  assert.match(source, /event\.evidence === "planned"/);
  assert.match(source, /row\.companyId !== companyId \|\| row\.assignedUserId !== actorId/);
});
