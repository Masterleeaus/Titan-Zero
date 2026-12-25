// Mounted internal API v1 booking writes (#1407 plan item 6, slice 2) against disposable PostgreSQL: owner or admin
// only, the canonical booking service in the request's tenant transaction, minimal answers with no customer
// identity, keyed writes whose replays never read as current after the booking changes, and two-business isolation.
import assert from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/node-postgres';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const { db, call, owner, admin, member, other, key, close } = await startApiV1({ bookingReads: true });
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.data; };
const refused = (response, status, code) => assert.deepEqual([response.status, response.body?.code], [status, code], JSON.stringify(response.body));
const hdr = k => ({ 'Idempotency-Key': k });
const hour = 3600000, base = Math.ceil(Date.now() / hour) * hour + 7 * 24 * hour;
const at = h => new Date(base + h * hour).toISOString();
const allDay = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(day => [day, { enabled: true, start: '00:00', end: '23:59' }]));
const SUMMARY = ['calendarId', 'companyId', 'endsAt', 'id', 'startsAt', 'status', 'version'];
const private_ = ['Jo Smith', 'jo@example.invalid', 'Customer called'];
const noIdentity = response => { for (const text of private_) assert.ok(!JSON.stringify(response.body).includes(text), JSON.stringify(response.body)); };

try {
  const { createDrizzleBookingStorage } = await import('../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts');
  const { createBookingService } = await import('../../../server/modules/chatbot/bookings/booking-service.ts');
  const setup = createBookingService({ storage: createDrizzleBookingStorage({ db: drizzle(db) }), enabled: true });
  const calA = await setup.createCalendar(A, { name: 'Alpha cleans', timezone: 'UTC', availability: allDay });
  const calB = await setup.createCalendar(B, { name: 'Beta cleans', timezone: 'UTC', availability: allDay });
  const body = { calendarId: calA.id, customerName: 'Jo Smith', customerEmail: 'jo@example.invalid', startsAt: at(1), endsAt: at(3) };

  delete process.env.CHATBOT_BOOKINGS_ENABLED;
  refused(await call('POST', '/bookings', owner, body, hdr(key())), 503, 'BOOKINGS_UNAVAILABLE');
  process.env.CHATBOT_BOOKINGS_ENABLED = 'true';

  // Owner or admin only; a key on every write; another business's calendar is not found.
  assert.equal((await call('POST', '/bookings', null, body, hdr(key()))).status, 401);
  assert.equal((await call('POST', '/bookings', member, body, hdr(key()))).status, 403);
  refused(await call('POST', '/bookings', owner, body), 400, 'IDEMPOTENCY_KEY_REQUIRED');
  refused(await call('POST', '/bookings', other, body, hdr(key())), 404, 'NOT_FOUND');
  refused(await call('POST', '/bookings', owner, { ...body, metadata: { notes: 'x' } }, hdr(key())), 400, 'INVALID_REQUEST');

  // Book: the minimal summary, never the customer's details; an exact retry answers the same receipt.
  const k1 = key();
  // Two identical first requests at once: same-key requests wait for each other, so both get one booking's receipt.
  const [createdResponse, racedResponse] = await Promise.all([call('POST', '/bookings', owner, body, hdr(k1)), call('POST', '/bookings', owner, body, hdr(k1))]);
  const created = ok(createdResponse); noIdentity(createdResponse);
  assert.deepEqual(ok(racedResponse), created);
  assert.equal(createdResponse.headers.get('cache-control'), 'no-store');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1', [A])).rows[0].n, 1);
  // A key belongs to its caller and business: the admin reusing the owner's key is a new request (the time is taken),
  // and the other business using it books on its own calendar.
  refused(await call('POST', '/bookings', admin, body, hdr(k1)), 409, 'BOOKING_CONFLICT');
  const betaBooked = ok(await call('POST', '/bookings', other, { ...body, calendarId: calB.id }, hdr(k1)));
  assert.equal(betaBooked.companyId, B);
  assert.deepEqual(Object.keys(created).sort(), SUMMARY);
  assert.deepEqual([created.status, created.version, created.startsAt, created.companyId], ['confirmed', 1, at(1), A]);
  assert.deepEqual(ok(await call('POST', '/bookings', owner, body, hdr(k1))), created);
  refused(await call('POST', '/bookings', owner, { ...body, customerName: 'Someone else' }, hdr(k1)), 409, 'IDEMPOTENCY_KEY_REUSED');
  // Booking rule refusals carry fixed messages, never the caller's input.
  const clash = await call('POST', '/bookings', admin, { ...body, startsAt: at(2), endsAt: at(4) }, hdr(key()));
  refused(clash, 409, 'BOOKING_CONFLICT'); noIdentity(clash);
  const noContact = await call('POST', '/bookings', owner, { ...body, customerEmail: undefined, startsAt: at(8), endsAt: at(9) }, hdr(key()));
  refused(noContact, 400, 'INVALID_REQUEST'); noIdentity(noContact);

  // Move needs the version read and a key; an exact retry of the same move answers the same receipt.
  const move = { startsAt: at(5), endsAt: at(7), expectedVersion: 1 };
  refused(await call('PATCH', `/bookings/${created.id}/time`, owner, move), 400, 'IDEMPOTENCY_KEY_REQUIRED');
  refused(await call('PATCH', `/bookings/${created.id}/time`, owner, { ...move, expectedVersion: 4 }, hdr(key())), 409, 'VERSION_CONFLICT');
  assert.equal((await call('PATCH', `/bookings/${created.id}/time`, other, move, hdr(key()))).status, 404);
  assert.equal((await call('PATCH', `/bookings/${created.id}/time`, member, move, hdr(key()))).status, 403);
  const k2 = key();
  const moved = ok(await call('PATCH', `/bookings/${created.id}/time`, admin, move, hdr(k2)));
  assert.deepEqual([moved.startsAt, moved.endsAt, moved.version], [at(5), at(7), 2]);
  assert.deepEqual(ok(await call('PATCH', `/bookings/${created.id}/time`, admin, move, hdr(k2))), moved);
  // An exact retry is answered from the ledger, so a later rule change (now a 30-day notice) cannot refuse it,
  // while a new move under the same rule is refused.
  await db.query('UPDATE chatbot_booking_calendars SET min_notice_minutes=43200 WHERE id=$1', [calA.id]);
  assert.deepEqual(ok(await call('PATCH', `/bookings/${created.id}/time`, admin, move, hdr(k2))), moved);
  refused(await call('PATCH', `/bookings/${created.id}/time`, admin, { startsAt: at(6), endsAt: at(8), expectedVersion: 2 }, hdr(key())), 422, 'BOOKING_REJECTED');
  await db.query('UPDATE chatbot_booking_calendars SET min_notice_minutes=0 WHERE id=$1', [calA.id]);
  refused(await call('PATCH', `/bookings/${created.id}/time`, admin, { ...move, startsAt: at(6) }, hdr(k2)), 409, 'IDEMPOTENCY_KEY_REUSED');
  // The create receipt no longer describes the booking, so its key now answers 409 rather than stale state.
  refused(await call('POST', '/bookings', owner, body, hdr(k1)), 409, 'IDEMPOTENCY_KEY_REUSED');

  // Cancel: recorded as the business; the reason never comes back; a retry answers the same receipt.
  assert.equal((await call('POST', `/bookings/${created.id}/cancel`, other, { expectedVersion: 2 }, hdr(key()))).status, 404);
  refused(await call('POST', `/bookings/${created.id}/cancel`, owner, { expectedVersion: 1 }, hdr(key())), 409, 'VERSION_CONFLICT');
  const k3 = key();
  const cancelResponse = await call('POST', `/bookings/${created.id}/cancel`, owner, { expectedVersion: 2, reason: 'Customer called' }, hdr(k3));
  const cancelled = ok(cancelResponse); noIdentity(cancelResponse);
  assert.deepEqual([cancelled.status, cancelled.version], ['cancelled', 3]);
  assert.deepEqual(ok(await call('POST', `/bookings/${created.id}/cancel`, owner, { expectedVersion: 2, reason: 'Customer called' }, hdr(k3))), cancelled);
  refused(await call('PATCH', `/bookings/${created.id}/time`, admin, move, hdr(k2)), 409, 'IDEMPOTENCY_KEY_REUSED');
  const rows = (await db.query("SELECT company_id::text AS company, status, version, cancelled_by FROM chatbot_appointments WHERE company_id=$1 ORDER BY starts_at", [A])).rows;
  assert.deepEqual(rows.map(r => [r.company, r.status, r.version, r.cancelled_by]), [[A, 'cancelled', 3, 'owner']]);
  // Receipts: one canonical ledger row per write, keyed to its caller; no business audit rows from booking writes.
  const ledger = (await db.query('SELECT company_id::text AS company, operation, actor FROM chatbot_booking_requests ORDER BY company_id, operation')).rows;
  assert.deepEqual(ledger.map(r => [r.company, r.operation, r.actor]), [[A, 'cancel', 'user:a-owner'], [A, 'create', 'user:a-owner'], [A, 'reschedule', 'user:a-admin'], [B, 'create', 'user:b-owner']]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE '%booking%'")).rows[0].n, 0);
  console.log('API_V1_BOOKING_WRITES_OK');
} finally { await close(); }
