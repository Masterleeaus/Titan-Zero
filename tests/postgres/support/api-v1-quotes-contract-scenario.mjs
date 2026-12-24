// Internal API v1 quotes contract (#1407): every answer matches its declared schema exactly; exact retries answer
// the same data and never present a since-changed record as the original receipt; a booking quote reissues once,
// with a draft successor; and only a current owner or admin of the business can act. Runs through tsx.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const STAFF = '55555555-5555-4555-8555-555555555555';
const { db, call, owner, admin, member, other, key, paidPlan, close } = await startApiV1({ bookingQuotes: true });
const { quoteRecord } = await import('../../../server/modules/business/quote-read.ts');
const { quoteJobRecord, reissuePreviewRecord } = await import('../../../server/api/v1/resources/quotes.ts');
const hdr = k => ({ 'Idempotency-Key': k });
/** The answer is {data} whose fields are exactly the declared schema's (strict: no extra field, none missing). */
const exact = (schema, response, status = 200) => {
  assert.equal(response.status, status, JSON.stringify(response.body));
  assert.deepEqual(Object.keys(response.body).sort(), ['data']);
  const parsed = schema.safeParse(response.body.data);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues ?? []));
  return response.body.data;
};
const refused = (response, status, code) => assert.deepEqual([response.status, response.body?.code], [status, code], JSON.stringify(response.body));
async function asCompany(company, work) {
  await db.query('BEGIN');
  try { await db.query("SELECT set_config('app.company_id',$1,true)", [company]); const out = await work(db); await db.query('COMMIT'); return out; }
  catch (error) { await db.query('ROLLBACK'); throw error; }
}

try {
  await paidPlan(A);
  const service = exactly(await call('POST', '/services', owner, { name: 'Regular clean', pricingMode: 'hourly', rateCents: 6000, currency: 'AUD', durationMinutes: 120 }, hdr(key())));
  const customer = exactly(await call('POST', '/customers', owner, { name: 'Jo Smith' }, hdr(key())));
  const body = { clientId: customer.id, serviceId: service.id, durationMinutes: 120, taxRateBps: 1000 };

  // Create: exact shape; an exact retry answers the same data; after the quote changes, the key is spent.
  const k = key();
  const quote = exact(quoteRecord, await call('POST', '/quotes', owner, body, hdr(k)));
  assert.deepEqual(exact(quoteRecord, await call('POST', '/quotes', owner, body, hdr(k))), quote);
  exact(quoteRecord, await call('GET', `/quotes/${quote.id}`, admin));
  const list = await call('GET', '/quotes', owner);
  assert.deepEqual(Object.keys(list.body).sort(), ['data', 'nextCursor']); list.body.data.forEach(q => assert.ok(quoteRecord.safeParse(q).success));
  const sent = exact(quoteRecord, await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'sent' }));
  assert.deepEqual(exact(quoteRecord, await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'sent' })), sent, 'a repeated status change answers the same record');
  refused(await call('POST', '/quotes', owner, body, hdr(k)), 409, 'IDEMPOTENCY_KEY_REUSED');

  // Job: exact shape; a repeat with the same title answers the same job; another title, or a changed job, is 409.
  exact(quoteRecord, await call('PATCH', `/quotes/${quote.id}/status`, owner, { status: 'approved' }));
  const job = exact(quoteJobRecord, await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Regular clean for Jo' }));
  assert.equal(job.status, 'draft');
  assert.deepEqual(exact(quoteJobRecord, await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Regular clean for Jo' })), job);
  refused(await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Another title' }), 409, 'JOB_ALREADY_CREATED');
  await db.query("UPDATE work_orders SET status='scheduled' WHERE id=$1", [job.id]);
  refused(await call('POST', `/quotes/${quote.id}/job`, owner, { title: 'Regular clean for Jo' }), 409, 'JOB_ALREADY_CREATED');
  const jobReceipts = (await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='business.job.create'", [A])).rows[0].n;
  assert.equal(jobReceipts, 1);

  // Booking quote: priced from the booking; after the booking moves, the preview says so and a reissue makes one
  // draft successor; an exact retry answers it; once the successor changes, the retry is 409.
  await db.query('INSERT INTO users(id,name) VALUES($1,$2)', [STAFF, 'Sam Cleaner']);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$2,'member')", [STAFF, A]);
  const { bindBookingCustomer, createQuoteForBooking } = await import('../../../server/modules/business/booking-quote-store.mjs');
  const calendar = (await db.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Main','Australia/Melbourne') RETURNING id", [A])).rows[0].id;
  const start = new Date(Date.now() + 7 * 86400000), end = new Date(start.getTime() + 2 * 3600000);
  const booking = (await db.query(`INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,blocked_range,staff_user_id,price_cents,currency,service_id,service_version)
    VALUES($1,$2,'Jo Smith',$3,$4,tstzrange($3,$4,'[)'),$5,12000,'AUD',$6,1) RETURNING id`, [A, calendar, start, end, STAFF, service.id])).rows[0].id;
  await asCompany(A, c => bindBookingCustomer(c, A, booking, { clientId: customer.id, verified: true }, STAFF));
  const original = (await asCompany(A, c => createQuoteForBooking(c, A, booking, { clientId: customer.id, serviceId: service.id, taxRateBps: 1000 }))).quote;
  const before = exact(reissuePreviewRecord, await call('GET', `/quotes/${original.id}/reissue`, owner));
  assert.deepEqual([before.eligible, before.bookingVersion, before.latestQuoteId], [false, 1, original.id]);
  await db.query("UPDATE chatbot_appointments SET version=version+1 WHERE id=$1", [booking]);
  const preview = exact(reissuePreviewRecord, await call('GET', `/quotes/${original.id}/reissue`, owner));
  assert.deepEqual([preview.eligible, preview.bookingVersion], [true, 2]);
  refused(await call('POST', `/quotes/${original.id}/reissue`, owner, { expectedVersion: 3, confirmed: true }), 409, undefined);
  const successor = exact(quoteRecord, await call('POST', `/quotes/${original.id}/reissue`, owner, { expectedVersion: 2, confirmed: true }));
  assert.deepEqual([successor.status, successor.supersedesQuoteId, successor.bookingVersion, successor.subtotalCents], ['draft', original.id, 2, 12000]);
  assert.deepEqual(exact(quoteRecord, await call('POST', `/quotes/${original.id}/reissue`, admin, { expectedVersion: 2, confirmed: true })), successor);
  assert.equal(exact(reissuePreviewRecord, await call('GET', `/quotes/${original.id}/reissue`, owner)).latestQuoteId, successor.id);
  exact(quoteRecord, await call('PATCH', `/quotes/${successor.id}/status`, owner, { status: 'sent' }));
  refused(await call('POST', `/quotes/${original.id}/reissue`, owner, { expectedVersion: 2, confirmed: true }), 409, 'QUOTE_ALREADY_REISSUED');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM estimates WHERE company_id=$1 AND supersedes_quote_id=$2', [A, original.id])).rows[0].n, 1);

  // Who can act: every quote route is for a current owner or admin of this business only.
  await paidPlan(B);
  const routes = [['GET', '/quotes'], ['GET', `/quotes/${quote.id}`], ['POST', '/quotes', body, true], ['PATCH', `/quotes/${quote.id}/status`, { status: 'sent' }],
    ['GET', `/quotes/${original.id}/reissue`], ['POST', `/quotes/${original.id}/reissue`, { expectedVersion: 2, confirmed: true }], ['POST', `/quotes/${quote.id}/job`, { title: 'x' }]];
  for (const [method, path, payload, keyed] of routes) {
    assert.equal((await call(method, path, null, payload, keyed ? hdr(key()) : {})).status, 401, `${method} ${path} signed out`);
    assert.equal((await call(method, path, member, payload, keyed ? hdr(key()) : {})).status, 403, `${method} ${path} as staff`);
    if (!keyed && path !== '/quotes') assert.equal((await call(method, path, other, payload)).status, 404, `${method} ${path} from another business`);
  }
  await db.query("DELETE FROM user_company_memberships WHERE user_id='a-admin'");
  for (const [method, path, payload, keyed] of routes) assert.equal((await call(method, path, admin, payload, keyed ? hdr(key()) : {})).status, 403, `${method} ${path} after removal`);
  console.log('API_V1_QUOTES_CONTRACT_OK');
} finally { await close(); }

function exactly(response) { assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.data; }
