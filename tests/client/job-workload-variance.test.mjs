// #1219: the jobs page shows full-job planned work and per-bucket cost variance from the existing server fields,
// with unknown values kept unknown (never shown as zero) and server shapes validated exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validJobWorkload, jobScheduledTime, validatedJobVisitPage, validatedJobFinancialSummary, jobFinancialMoney } from '../../client/src/lib/business-job-form.ts';
import { jobWorkload } from '../../server/modules/business/job-workload.mjs';
import { getJobFinancialSummary } from '../../server/modules/business/job-financial-summary.mjs';

const co = '11111111-1111-4111-8111-111111111111', job = '22222222-2222-4222-8222-222222222222';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = (h, m = 0) => new Date(Date.UTC(2026, 11, 21, h, m));
const visit = (n, status = 'scheduled', assignedUserId = id(900), start = at(8), end = at(10)) =>
  ({ id: id(n), companyId: co, workOrderId: job, status, assignedUserId, scheduledStart: start, scheduledEnd: end });
const wire = v => JSON.parse(JSON.stringify(v));

test('the client accepts exactly what the server workload projection produces', () => {
  const cases = [
    [],
    [visit(1), visit(2, 'arrived', id(901)), visit(3, 'scheduled', null, at(9), at(9, 30)), visit(4, 'completed'), visit(5, 'cancelled')],
    [visit(1), visit(2, 'scheduled', null, at(10), at(9))],
    [visit(1, 'scheduled', id(900), at(8), new Date(at(8).getTime() + 90_000))],
  ];
  for (const visits of cases) assert.equal(validJobWorkload(wire(jobWorkload(co, job, visits)), visits.length), true);
  const known = jobWorkload(co, job, cases[1]);
  assert.deepEqual(known, { assignedVisits: 2, unassignedVisits: 1, assignedStaffCount: 2, invalidIntervals: 0,
    assignedScheduledMinutes: 240, unassignedScheduledMinutes: 30, totalScheduledMinutes: 270 });
  const invalid = jobWorkload(co, job, cases[2]);
  assert.equal(invalid.invalidIntervals, 1);
  assert.equal(invalid.totalScheduledMinutes, null);
});

test('workload that would show fake time, staff or zero is refused', () => {
  const good = { assignedVisits: 2, unassignedVisits: 1, assignedStaffCount: 1, invalidIntervals: 0,
    assignedScheduledMinutes: 240, unassignedScheduledMinutes: 30, totalScheduledMinutes: 270 };
  assert.equal(validJobWorkload(good, 3), true);
  for (const patch of [
    { totalScheduledMinutes: 271 }, { assignedScheduledMinutes: 0 }, { unassignedScheduledMinutes: 0 },
    { assignedStaffCount: 3 }, { assignedStaffCount: 0 }, { assignedVisits: -1 }, { assignedVisits: 1.5 },
    { invalidIntervals: 1 }, // unknown intervals must make every time unknown
    { invalidIntervals: 4, assignedScheduledMinutes: null, unassignedScheduledMinutes: null, totalScheduledMinutes: null },
    { totalScheduledMinutes: null }, { totalScheduledMinutes: '270' }, { totalScheduledMinutes: -1 }, { extra: 1 },
  ]) assert.equal(validJobWorkload({ ...good, ...patch }, 3), false, JSON.stringify(patch));
  assert.equal(validJobWorkload(good, 2), false, 'more open visits than the job has');
  assert.equal(validJobWorkload({ ...good, invalidIntervals: 1, assignedScheduledMinutes: null, unassignedScheduledMinutes: null, totalScheduledMinutes: null }, 3), true);
  for (const bad of [null, [], 'x']) assert.equal(validJobWorkload(bad, 3), false);
});

test('scheduled time displays unknown distinctly from zero', () => {
  assert.equal(jobScheduledTime(null), 'Unknown');
  assert.equal(jobScheduledTime(0), '0 min');
  assert.equal(jobScheduledTime(1.5), '2 min');
  assert.equal(jobScheduledTime(0.2), 'Under 1 min');
  assert.equal(jobScheduledTime(270), '4 h 30 min');
  assert.equal(jobScheduledTime(120), '2 h');
  assert.equal(jobScheduledTime(Number.NaN), 'Unknown');
});

test('every visit page carries the same full-job workload, validated with the page', () => {
  const visits = Array.from({ length: 150 }, (_, i) => visit(i + 1, 'scheduled', i < 149 ? id(900) : null));
  const workload = wire(jobWorkload(co, job, visits));
  const rows = o => visits.slice(o, o + 100).map(v => wire({ ...v, scheduledStart: undefined, scheduledEnd: undefined }));
  const page = o => ({ companyId: co, jobId: job, jobStatus: 'scheduled', total: 150, offset: o, rows: rows(o), actions: ['cancelled'], workload });
  assert.deepEqual(validatedJobVisitPage(page(0), co, job, 0).workload, validatedJobVisitPage(page(100), co, job, 100).workload);
  assert.equal(workload.totalScheduledMinutes, 150 * 120);
  assert.throws(() => validatedJobVisitPage({ ...page(0), workload: { ...workload, assignedVisits: 151 } }, co, job, 0), /unavailable/);
});

function summaryClient(assessment) {
  const row = { id: job, companyId: co, clientId: id(7), currency: 'AUD', totalCents: 11000, quotes: [], invoice: null,
    receiptTotal: '0', badReceipt: false, assessment };
  return { async query() { return { rows: [row] }; } };
}
const bucket = (labour, materials) => ({ labour, materials, equipment: null, transport: 0, overhead: 0, other: 0 });

test('per-bucket variance from the server is accepted, and a mismatched bucket is refused', async () => {
  const known = wire(await getJobFinancialSummary(summaryClient({ version: 2, currency: 'AUD', estimated: bucket(8000, 1000), actual: bucket(12000, 500) }), co, job));
  const s = validatedJobFinancialSummary(known, co, job);
  assert.deepEqual(s.varianceByBucket, { labour: 4000, materials: -500, equipment: null, transport: 0, overhead: 0, other: 0 });
  assert.equal(jobFinancialMoney(s.varianceByBucket.materials, s.currency), '−AUD 5.00');
  assert.equal(jobFinancialMoney(s.varianceByBucket.equipment, s.currency), 'Unknown');
  assert.equal(jobFinancialMoney(s.varianceByBucket.transport, s.currency), 'AUD 0.00');
  for (const varianceByBucket of [{ ...known.varianceByBucket, equipment: 0 }, { ...known.varianceByBucket, labour: 4001 },
    { ...known.varianceByBucket, extra: 0 }, undefined]) {
    assert.throws(() => validatedJobFinancialSummary({ ...known, varianceByBucket }, co, job), /could not be verified/);
  }
  const mismatch = wire(await getJobFinancialSummary(summaryClient({ version: 1, currency: 'USD', estimated: bucket(1, 1), actual: bucket(1, 1) }), co, job));
  assert.equal(mismatch.costReconciliationRequired, true);
  assert.deepEqual(validatedJobFinancialSummary(mismatch, co, job).varianceByBucket,
    { labour: null, materials: null, equipment: null, transport: null, overhead: null, other: null });
});

test('the mounted jobs page renders the workload and per-bucket variance from validated data only', () => {
  const page = readFileSync(new URL('../../client/src/pages/BusinessJobsPage.tsx', import.meta.url), 'utf8');
  assert.match(page, /\{page&&!visits\.isFetching&&<JobWorkloadSummary workload=\{page\.workload\}\/>\}/);
  assert.match(page, /jobFinancialMoney\(s\.varianceByBucket\[bucket\],s\.currency\)/);
  assert.match(page, /not staff capacity, availability or permission to assign/);
  assert.doesNotMatch(page, /varianceByBucket\[bucket\]\?\?0/);
});
