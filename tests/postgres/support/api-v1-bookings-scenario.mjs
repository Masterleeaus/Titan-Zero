// Mounted internal API v1 bookings (#1407 plan item 6) against disposable PostgreSQL: the canonical booking
// service under the request's tenant transaction, the booking switch, member access, repeat-request keys,
// version checks and two-business isolation.
import assert from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/node-postgres';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const { db, call, owner, member, other, key, close } = await startApiV1({ bookings: true });
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.data; };
const refused = (response, status, code) => assert.deepEqual([response.status, response.body?.code], [status, code], JSON.stringify(response.body));
const hdr = k => ({ 'Idempotency-Key': k });
const hour = 3600000;
const base = Math.ceil(Date.now() / hour) * hour + 7 * 24 * hour;
const at = h => new Date(base + h * hour).toISOString();
const allDay = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(day => [day, { enabled: true, start: '00:00', end: '23:59' }]));

try {
  // Calendars are set up on the booking settings screen; here the owner's service makes one per business.
  const { createDrizzleBookingStorage } = await import('../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts');
  const { createBookingService } = await import('../../../server/modules/chatbot/bookings/booking-service.ts');
  const setup = createBookingService({ storage: createDrizzleBookingStorage({ db: drizzle(db) }), enabled: true });
  const calA = await setup.createCalendar(A, { name: 'Alpha cleans', timezone: 'UTC', availability: allDay });
  const calB = await setup.createCalendar(B, { name: 'Beta cleans', timezone: 'UTC', availability: allDay });

  // The switch: off means no booking work at all.
  delete process.env.CHATBOT_BOOKINGS_ENABLED;
  refused(await call('GET', '/calendars', member), 503, 'BOOKINGS_UNAVAILABLE');
  process.env.CHATBOT_BOOKINGS_ENABLED = 'true';

  assert.equal((await call('GET', '/calendars')).status, 401);
  assert.deepEqual(ok(await call('GET', '/calendars', member)).map(c => c.id), [calA.id]);
  assert.deepEqual(ok(await call('GET', '/calendars', other)).map(c => c.id), [calB.id]);

  // Free times come from the calendar's own hours; another business's calendar is not found.
  const range = `from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(6))}`;
  const free = ok(await call('GET', `/calendars/${calA.id}/availability?${range}&durationMinutes=60`, member));
  assert.equal(free.calendarId, calA.id); assert.ok(free.slots.length > 0);
  assert.equal((await call('GET', `/calendars/${calA.id}/availability?${range}`, other)).status, 404);
  refused(await call('GET', `/calendars/${calA.id}/availability?${range}&extra=1`, member), 400, 'INVALID_REQUEST');

  // Booking needs a repeat-request key; staff can book; a replay returns the first booking.
  const body = { calendarId: calA.id, customerName: 'Jo Smith', customerEmail: 'jo@example.invalid', startsAt: at(1), endsAt: at(3), metadata: { notes: 'Back door' } };
  refused(await call('POST', '/bookings', member, body), 400, 'IDEMPOTENCY_KEY_REQUIRED');
  const k = key();
  const booked = ok(await call('POST', '/bookings', member, body, hdr(k)));
  assert.equal(booked.status, 'confirmed'); assert.equal(booked.calendarId, calA.id); assert.equal(booked.customerName, 'Jo Smith');
  assert.equal(booked.version, 1); assert.equal(booked.startsAt, at(1));
  assert.deepEqual(ok(await call('POST', '/bookings', member, body, hdr(k))), booked);
  refused(await call('POST', '/bookings', member, { ...body, customerName: 'Someone else' }, hdr(k)), 409, 'IDEMPOTENCY_KEY_REUSED');
  // The service's own rules come back with v1 codes and the request's field names.
  refused(await call('POST', '/bookings', member, { ...body, startsAt: at(2), endsAt: at(4) }, hdr(key())), 409, 'BOOKING_CONFLICT');
  const noContact = await call('POST', '/bookings', member, { ...body, customerEmail: undefined, startsAt: at(8), endsAt: at(9) }, hdr(key()));
  refused(noContact, 400, 'INVALID_REQUEST'); assert.match(noContact.body.error, /customerEmail or customerPhone/);
  refused(await call('POST', '/bookings', member, { ...body, surprise: true }, hdr(key())), 400, 'INVALID_REQUEST');
  // Beta can't book on Alpha's calendar, read, move or cancel Alpha's booking.
  refused(await call('POST', '/bookings', other, { ...body, startsAt: at(10), endsAt: at(11) }, hdr(key())), 404, 'NOT_FOUND');
  assert.equal((await call('GET', `/bookings/${booked.id}`, other)).status, 404);
  assert.equal((await call('PATCH', `/bookings/${booked.id}/time`, other, { startsAt: at(4), endsAt: at(6), expectedVersion: 1 })).status, 404);
  assert.equal((await call('POST', `/bookings/${booked.id}/cancel`, other, { expectedVersion: 1 })).status, 404);

  // Read and list, with cursor paging.
  assert.deepEqual(ok(await call('GET', `/bookings/${booked.id}`, member)), booked);
  const second = ok(await call('POST', '/bookings', owner, { ...body, customerPhone: '+61400000000', customerEmail: undefined, startsAt: at(4), endsAt: at(5) }, hdr(key())));
  const first = await call('GET', `/calendars/${calA.id}/bookings?${range}&limit=1`, member);
  assert.deepEqual(ok(first).map(b => b.id), [booked.id]); assert.ok(first.body.nextCursor);
  const next = await call('GET', `/calendars/${calA.id}/bookings?${range}&limit=1&cursor=${first.body.nextCursor}`, member);
  assert.deepEqual(ok(next).map(b => b.id), [second.id]);
  assert.equal((await call('GET', `/calendars/${calA.id}/bookings?${range}`, other)).status, 404);
  assert.deepEqual(ok(await call('GET', `/calendars/${calB.id}/bookings?${range}`, other)), []);

  // Moving needs the version that was read; the length stays the caller's choice.
  refused(await call('PATCH', `/bookings/${booked.id}/time`, member, { startsAt: at(6), endsAt: at(8), expectedVersion: 7 }), 409, 'VERSION_CONFLICT');
  const moved = ok(await call('PATCH', `/bookings/${booked.id}/time`, member, { startsAt: at(6), endsAt: at(8), expectedVersion: 1 }));
  assert.deepEqual([moved.startsAt, moved.endsAt, moved.version], [at(6), at(8), 2]);
  refused(await call('PATCH', `/bookings/${booked.id}/time`, member, { startsAt: at(6), localStart: 'x', expectedVersion: 2 }), 400, 'INVALID_REQUEST');

  // Cancelling records the business as the canceller.
  refused(await call('POST', `/bookings/${booked.id}/cancel`, member, { expectedVersion: 1 }), 409, 'VERSION_CONFLICT');
  const cancelled = ok(await call('POST', `/bookings/${booked.id}/cancel`, member, { expectedVersion: 2, reason: 'Customer called' }));
  assert.deepEqual([cancelled.status, cancelled.cancelledBy, cancelled.statusReason], ['cancelled', 'owner', 'Customer called']);

  const rows = (await db.query('SELECT company_id::text AS company, status FROM chatbot_appointments ORDER BY starts_at')).rows;
  assert.deepEqual(rows, [{ company: A, status: 'confirmed' }, { company: A, status: 'cancelled' }]);
  console.log('API_V1_BOOKINGS_OK');
} finally { await close(); }
