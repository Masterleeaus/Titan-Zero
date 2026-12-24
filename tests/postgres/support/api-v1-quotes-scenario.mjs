// Internal API v1 (#1407) quotes scenario; run by tenant-postgres-api-v1-quotes.test.mjs through tsx.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const { db, call, owner, admin, member, other, key, paidPlan, close } = await startApiV1();
try {
  const service = (await call('POST', '/services', owner, { name: 'Regular clean', pricingMode: 'hourly', rateCents: 6000, currency: 'AUD', durationMinutes: 120 }, { 'Idempotency-Key': key() })).body.data;
  const customer = (await call('POST', '/customers', owner, { name: 'Jo Smith' }, { 'Idempotency-Key': key() })).body.data;
  const property = (await call('POST', `/customers/${customer.id}/properties`, owner, { address: '1 Test Street' }, { 'Idempotency-Key': key() })).body.data;
  const betaService = (await call('POST', '/services', other, { name: 'Beta clean', pricingMode: 'fixed', rateCents: 9000, currency: 'AUD', durationMinutes: 60 }, { 'Idempotency-Key': key() })).body.data;
  const betaCustomer = (await call('POST', '/customers', other, { name: 'Beta Customer' }, { 'Idempotency-Key': key() })).body.data;
  const body = { clientId: customer.id, propertyId: property.id, serviceId: service.id, durationMinutes: 180, taxRateBps: 1000 };

  // Creating a quote needs a paid plan; staff can't create quotes.
  const k = key();
  const unpaid = await call('POST', '/quotes', owner, body, { 'Idempotency-Key': k });
  assert.deepEqual([unpaid.status, unpaid.body.code], [402, 'PAID_PLAN_REQUIRED']);
  // Reissuing also creates a quote, so it needs a paid plan too.
  const unpaidReissue = await call('POST', `/quotes/${key()}/reissue`, owner, { expectedVersion: 1, confirmed: true });
  assert.deepEqual([unpaidReissue.status, unpaidReissue.body.code], [402, 'PAID_PLAN_REQUIRED']);
  await paidPlan(A); await paidPlan(B);
  assert.equal((await call('POST', '/quotes', member, body, { 'Idempotency-Key': k })).status, 403);

  // Priced from the catalogue, idempotent, one audit receipt.
  const created = await call('POST', '/quotes', owner, body, { 'Idempotency-Key': k });
  assert.equal(created.status, 200);
  const quote = created.body.data;
  assert.deepEqual([quote.companyId, quote.clientId, quote.status, quote.subtotalCents, quote.taxCents, quote.totalCents, quote.serviceName], [A, customer.id, 'draft', 18000, 1800, 19800, 'Regular clean']);
  assert.deepEqual((await call('POST', '/quotes', owner, body, { 'Idempotency-Key': k })).body.data.id, quote.id, 'an exact retry returns the same quote');
  assert.equal((await call('POST', '/quotes', owner, { ...body, taxRateBps: 0 }, { 'Idempotency-Key': k })).body.code, 'IDEMPOTENCY_KEY_REUSED');
  const receipts = action => db.query("SELECT resource_id FROM audit_logs WHERE company_id=$1 AND action=$2", [A, action]).then(r => r.rows.map(x => x.resource_id));
  assert.deepEqual(await receipts('business.quote.create'), [quote.id]);
  assert.equal((await call('POST', '/quotes', owner, { ...body, clientId: betaCustomer.id }, { 'Idempotency-Key': key() })).status, 404, 'another business\'s customer');
  assert.equal((await call('POST', '/quotes', owner, { ...body, serviceId: betaService.id }, { 'Idempotency-Key': key() })).status, 404, 'another business\'s service');

  // Lists and reads stay within the business.
  const beta = (await call('POST', '/quotes', other, { clientId: betaCustomer.id, serviceId: betaService.id, durationMinutes: 60, taxRateBps: 1000 }, { 'Idempotency-Key': key() })).body.data;
  assert.deepEqual((await call('GET', '/quotes', admin)).body.data.map(q => q.id), [quote.id]);
  assert.equal((await call('GET', `/quotes/${beta.id}`, owner)).status, 404);
  assert.equal((await call('PATCH', `/quotes/${beta.id}/status`, owner, { status: 'sent' })).status, 404);
  assert.equal((await call('POST', `/quotes/${beta.id}/job`, owner, { title: 'Taken' })).status, 404);
  assert.equal((await call('GET', `/quotes/${quote.id}`, member)).status, 403);

  // Lifecycle: send, approve (a repeat is a no-op with no second receipt), then the job.
  assert.equal((await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'sent' })).body.data.status, 'sent');
  assert.equal((await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'approved' })).body.data.status, 'approved');
  assert.equal((await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'approved' })).body.data.status, 'approved');
  assert.equal((await receipts('business.quote.transition')).length, 2);
  assert.equal((await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'draft' })).body.code, 'INVALID_REQUEST');
  const job = await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Regular clean for Jo' });
  assert.equal(job.status, 200); assert.equal(job.body.data.clientId, customer.id);
  const again = await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Regular clean for Jo' });
  assert.equal(again.body.data.id, job.body.data.id, 'the job is created once');
  assert.deepEqual(await receipts('business.job.create'), [job.body.data.id]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM work_orders WHERE company_id=$1', [B])).rows[0].n, 0);
} finally { await close(); }
console.log('API_V1_QUOTES_OK');
