// Mounted internal API v1 booking writes (#1407 plan item 6, slice 2) against disposable PostgreSQL: owner or admin
// only, the canonical booking service in the request's tenant transaction, minimal answers with no customer
// identity, keyed writes whose replays never read as current after the booking changes, and two-business isolation.
import assert from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/node-postgres';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

// Booking writes stay held: not in V1_ROUTES or OpenAPI. This scenario mounts them on its own test app only.
const heldRoutes = async () => (await import('../../../server/api/v1/resources/booking-writes.ts')).bookingWriteRoutes;
const { db, call, owner, admin, member, other, key, close } = await startApiV1({ bookingReads: true, heldRoutes });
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

  // Cross-lane race, interleaved with raw SQL standing in for a booking-screen write: the screens share the canonical
  // ledger (same caller and key) but not this lane's lock. The raw transaction holds the exact receipt for this request
  // uncommitted (pointing at a booking already moved to version 2), so this lane's ledger read misses and its canonical
  // write blocks on that receipt's key. The test proves the block (pg_blocking_pids) before committing; the canonical
  // writer then answers the moved booking. This lane must refuse it and keep nothing of its own attempt.
  const pg = (await import('pg')).default;
  const { requestFingerprint } = await import('../../../server/modules/chatbot/bookings/idempotency.ts');
  const { validateAppointmentInput } = await import('../../../server/modules/chatbot/bookings/validation.ts');
  const template = ok(await call('POST', '/bookings', owner, { ...body, startsAt: at(40), endsAt: at(42) }, hdr(key())));
  const kRace = key(), raceBody = { ...body, startsAt: at(48), endsAt: at(50) };
  const raceHash = requestFingerprint(A, 'create', 'user:a-owner', { status: 'confirmed', value: validateAppointmentInput(
    { calendar_id: calA.id, customer_name: 'Jo Smith', starts_at: raceBody.startsAt, ends_at: raceBody.endsAt, customer_email: 'jo@example.invalid' }, null) });
  const screen = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await screen.connect();
  try {
    await screen.query('BEGIN');
    await screen.query('CREATE TEMP TABLE race_copy ON COMMIT DROP AS SELECT * FROM chatbot_appointments WHERE id=$1', [template.id]);
    const moved = (await screen.query("UPDATE race_copy SET id=gen_random_uuid()::text, starts_at=$1, ends_at=$2, version=2 RETURNING id", [at(44), at(46)])).rows[0].id;
    await screen.query('INSERT INTO chatbot_appointments SELECT * FROM race_copy');
    await screen.query("INSERT INTO chatbot_booking_requests(company_id, operation, actor, idempotency_key, request_hash, appointment_id) VALUES ($1,'create','user:a-owner',$2,$3,$4)", [A, kRace, raceHash, moved]);
    const writerPid = (await screen.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const pending = call('POST', '/bookings', owner, raceBody, hdr(kRace));
    // Bounded: the v1 request must be seen blocked by exactly this raw writer before it commits, or the test fails.
    let blocked = false;
    for (let i = 0; i < 400 && !blocked; i += 1) {
      blocked = (await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid <> $1 AND $1 = ANY(pg_blocking_pids(pid))', [writerPid])).rows[0].n === 1;
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(blocked, 'the v1 write must be blocked by the uncommitted screen receipt before it commits');
    await screen.query('COMMIT');
    refused(await pending, 409, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1 AND starts_at=$2', [A, raceBody.startsAt])).rows[0].n, 0);
    refused(await call('POST', '/bookings', owner, raceBody, hdr(kRace)), 409, 'IDEMPOTENCY_KEY_REUSED');
  } finally { await screen.end().catch(() => {}); }

  // Refusal mapping only: a stand-in test trigger raises the SQLSTATEs of the linked-visit guards (PZ001, PZ002) for
  // chosen times, and each keeps its own fixed code, not a generic time conflict. This is not the 0054/0102/0103 chain.
  await db.query(`CREATE FUNCTION api_v1_test_visit_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.starts_at = '${at(60)}'::timestamptz THEN RAISE EXCEPTION 'Linked visit requires staff review' USING ERRCODE='PZ001'; END IF;
    IF NEW.starts_at = '${at(62)}'::timestamptz THEN RAISE EXCEPTION 'Linked visit is being updated' USING ERRCODE='PZ002'; END IF;
    RETURN NEW; END $$`);
  await db.query('CREATE TRIGGER api_v1_test_visit_guard BEFORE UPDATE ON chatbot_appointments FOR EACH ROW EXECUTE FUNCTION api_v1_test_visit_guard()');
  refused(await call('PATCH', `/bookings/${template.id}/time`, owner, { startsAt: at(60), endsAt: at(61), expectedVersion: 1 }, hdr(key())), 409, 'LINKED_VISIT_REVIEW_REQUIRED');
  refused(await call('PATCH', `/bookings/${template.id}/time`, owner, { startsAt: at(62), endsAt: at(63), expectedVersion: 1 }, hdr(key())), 409, 'LINKED_VISIT_BUSY');
  assert.equal((await db.query('SELECT version FROM chatbot_appointments WHERE id=$1', [template.id])).rows[0].version, 1);
  console.log('API_V1_BOOKING_WRITES_OK');
} finally { await close(); }
