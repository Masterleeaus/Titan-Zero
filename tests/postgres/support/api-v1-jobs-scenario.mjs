// Internal API v1 (#1407) jobs, visits and my-visits scenario; run by tenant-postgres-api-v1-jobs.test.mjs through tsx.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const STAFF = '55555555-5555-4555-8555-555555555555', OTHER_STAFF = '66666666-6666-4666-8666-666666666666', BETA_STAFF = '77777777-7777-4777-8777-777777777777';
const { db, call, token, owner, admin, member, other, key, paidPlan, close } = await startApiV1();
try {
  await db.query('INSERT INTO users(id,name) VALUES($1,$2),($3,$4),($5,$6)', [STAFF, 'Sam Cleaner', OTHER_STAFF, 'Alex Cleaner', BETA_STAFF, 'Beta Cleaner']);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$4,'member'),($2,$4,'member'),($3,$5,'member')", [STAFF, OTHER_STAFF, BETA_STAFF, A, B]);
  const staff = token(STAFF, A), otherStaff = token(OTHER_STAFF, A), betaStaff = token(BETA_STAFF, B);
  await paidPlan(A); await paidPlan(B);
  const makeJob = async (auth, title) => {
    const service = (await call('POST', '/services', auth, { name: title, pricingMode: 'fixed', rateCents: 15000, currency: 'AUD', durationMinutes: 120 }, { 'Idempotency-Key': key() })).body.data;
    const customer = (await call('POST', '/customers', auth, { name: `${title} customer` }, { 'Idempotency-Key': key() })).body.data;
    const quote = (await call('POST', '/quotes', auth, { clientId: customer.id, serviceId: service.id, durationMinutes: 120, taxRateBps: 1000 }, { 'Idempotency-Key': key() })).body.data;
    await call('PATCH', `/quotes/${quote.id}/status`, auth, { status: 'sent' });
    await call('PATCH', `/quotes/${quote.id}/status`, auth, { status: 'approved' });
    return (await call('POST', `/quotes/${quote.id}/job`, auth, { title })).body.data;
  };
  const job = await makeJob(owner, 'Regular clean');
  const betaJob = await makeJob(other, 'Beta clean');

  // Jobs: owner and admin only; reads stay within the business.
  assert.deepEqual((await call('GET', '/jobs', admin)).body.data.map(j => j.id), [job.id]);
  assert.equal((await call('GET', '/jobs', member)).status, 403);
  assert.equal((await call('GET', `/jobs/${job.id}`, owner)).body.data.title, 'Regular clean');
  for (const [method, path, body] of [['GET', `/jobs/${betaJob.id}`], ['PATCH', `/jobs/${betaJob.id}/status`, { status: 'scheduled' }], ['GET', `/jobs/${betaJob.id}/visits`], ['POST', `/jobs/${betaJob.id}/visits`, { start: '2027-01-04T09:00:00+11:00', end: '2027-01-04T11:00:00+11:00' }]])
    assert.equal((await call(method, path, owner, body)).status, 404, `${method} ${path} from Alpha`);

  // Visits: schedule, assign, schedule the job; overlapping assignment refused.
  const visit = (await call('POST', `/jobs/${job.id}/visits`, owner, { start: '2027-01-04T09:00:00+11:00', end: '2027-01-04T11:00:00+11:00' })).body.data;
  assert.equal(visit.workOrderId, job.id);
  assert.equal((await call('POST', `/jobs/${job.id}/visits`, owner, { start: '2027-01-04T11:00:00+11:00', end: '2027-01-04T09:00:00+11:00' })).status, 400, 'an end before the start is refused');
  const assigned = await call('PATCH', `/jobs/${job.id}/visits/${visit.id}/assignment`, owner, { userId: STAFF });
  assert.equal(assigned.body.data.assignedUserId, STAFF);
  assert.equal((await call('PATCH', `/jobs/${job.id}/visits/${visit.id}/assignment`, owner, { userId: BETA_STAFF })).status, 409, 'staff from another business cannot be assigned');
  assert.equal((await call('PATCH', `/jobs/${job.id}/status`, owner, { status: 'scheduled' })).body.data.status, 'scheduled');
  const page = await call('GET', `/jobs/${job.id}/visits?limit=1`, owner);
  assert.deepEqual(page.body.data.map(v => v.id), [visit.id]);

  // My visits: staff see and update only their own; nobody else's, and nothing across businesses.
  assert.deepEqual((await call('GET', '/me/visits', staff)).body.data.map(v => [v.id, v.title, v.jobStatus]), [[visit.id, 'Regular clean', 'scheduled']]);
  assert.deepEqual((await call('GET', '/me/visits', otherStaff)).body.data, []);
  assert.deepEqual((await call('GET', '/me/visits', betaStaff)).body.data, []);
  assert.equal((await call('PATCH', `/me/visits/${job.id}/${visit.id}/status`, otherStaff, { status: 'arrived' })).status, 404, 'another staff member\'s visit');
  assert.equal((await call('PATCH', `/me/visits/${job.id}/${visit.id}/status`, betaStaff, { status: 'arrived' })).status, 404, 'another business');
  const arrived = await call('PATCH', `/me/visits/${job.id}/${visit.id}/status`, staff, { status: 'arrived' });
  assert.equal(arrived.status, 200); assert.equal(arrived.body.data.status, 'arrived'); assert.ok(arrived.body.data.arrivedAt);
  assert.equal((await call('PATCH', `/me/visits/${job.id}/${visit.id}/status`, staff, { status: 'arrived' })).status, 200, 'a repeat is a no-op');
  assert.equal((await call('PATCH', `/me/visits/${job.id}/${visit.id}/status`, staff, { status: 'completed' })).body.code, 'INVALID_REQUEST', 'completion needs a note');
  const receipts = (await db.query("SELECT user_id,resource_id,metadata FROM audit_logs WHERE company_id=$1 AND action='business.visit.transition'", [A])).rows;
  assert.deepEqual(receipts.map(r => [r.user_id, r.resource_id, r.metadata.source]), [[STAFF, visit.id, 'assigned-staff']], 'one receipt for the one real change');
  assert.equal((await call('GET', '/jobs', staff)).status, 403, 'staff cannot list every job');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM visits WHERE company_id=$1', [B])).rows[0].n, 0);
} finally { await close(); }
console.log('API_V1_JOBS_OK');
