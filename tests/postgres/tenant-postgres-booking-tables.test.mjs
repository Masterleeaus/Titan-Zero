// Migrations 0052, 0053, 0056, 0086 and 0088 (issues #630, #706): the booking tables, the Scheduled booking fields, staff hours and
// time off, and calendar notice and versions, on real PostgreSQL.
// Runs only against the disposable database built by scripts/tenant-postgres-prepare.mjs (CI job tenant-postgres).
// Covers: chatbot_booking_calendars, chatbot_appointments, chatbot_booking_reminders, chatbot_booking_settings,
// chatbot_booking_requests and chatbot_booking_holds, and the booking service on the Drizzle storage (repeat-request
// keys, version checks, who cancelled). One file, so its tests never run alongside each other on the shared tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { A, B, enabled, insertUsers } from './tenant-postgres-support.mjs';
import { createBookingService } from '../../server/modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';

const TABLES = [
  'chatbot_booking_requests', 'chatbot_booking_holds', 'chatbot_booking_reminders',
  'chatbot_appointments', 'chatbot_booking_settings', 'chatbot_booking_calendars',
  'chatbot_booking_staff_time_off', 'chatbot_booking_staff_hours',
];
const STAFF = 'booking-staff-1';
const STAFF_B = 'booking-staff-b';
const STAFF_OFF = 'booking-staff-off';
const KEY = 'create:abc12345';
const HASH = 'a'.repeat(64);

async function setup() {
  const pool = new pg.Pool({ connectionString: process.env.TENANT_PG_INTEGRATION_URL, max: 4 });
  await pool.query(`TRUNCATE ${TABLES.join(', ')} CASCADE`);
  await pool.query('DELETE FROM users WHERE id = ANY($1)', [[STAFF, STAFF_B, STAFF_OFF]]);
  await insertUsers(pool, [{ id: STAFF }, { id: STAFF_B }, { id: STAFF_OFF }]);
  // STAFF and STAFF_OFF work for company A, STAFF_B for company B. STAFF_OFF's account is switched off.
  await pool.query(
    `INSERT INTO user_company_memberships (user_id, company_id) VALUES ($1, $3), ($2, $4), ($5, $3)`,
    [STAFF, STAFF_B, A, B, STAFF_OFF]);
  await pool.query('UPDATE users SET is_active = false WHERE id = $1', [STAFF_OFF]);
  return { pool, close: () => pool.end() };
}

async function calendar(pool, company, bufferMinutes = 0) {
  const { rows } = await pool.query(
    `INSERT INTO chatbot_booking_calendars (company_id, name, timezone, buffer_minutes)
     VALUES ($1, 'Main', 'Australia/Melbourne', $2) RETURNING id`,
    [company, bufferMinutes],
  );
  return rows[0].id;
}

/** Inserts a booking. blocked_range is sent as given (default: left out); the database derives its own. */
async function appointment(pool, company, calendarId, start, end, extra = {}) {
  const cols = ['company_id', 'calendar_id', 'customer_name', 'starts_at', 'ends_at'];
  const vals = [company, calendarId, 'Pat', start, end];
  for (const [k, v] of Object.entries(extra)) { cols.push(k); vals.push(v); }
  const { rows } = await pool.query(
    `INSERT INTO chatbot_appointments (${cols.join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, version`,
    vals,
  );
  return rows[0];
}

/** Runs fn as desk_app inside a transaction scoped to one company, as withTenant() does. */
async function asTenant(pool, company, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE desk_app');
    await c.query(`SELECT set_config('app.company_id', $1, true)`, [company]);
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => e.code === code, `expected SQLSTATE ${code}`);
}

test('0052: two confirmed bookings on one calendar cannot overlap, and a cancelled one does not block', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const cal = await calendar(f.pool, A);
    const first = await appointment(f.pool, A, cal, '2026-12-20T00:00:00Z', '2026-12-20T01:00:00Z');
    await rejects(appointment(f.pool, A, cal, '2026-12-20T00:30:00Z', '2026-12-20T01:30:00Z'), '23P01');
    await f.pool.query(`UPDATE chatbot_appointments SET status = 'cancelled', cancelled_by = 'customer', cancelled_at = now() WHERE id = $1`, [first.id]);
    await appointment(f.pool, A, cal, '2026-12-20T00:30:00Z', '2026-12-20T01:30:00Z');
  } finally {
    await f.close();
  }
});

test('0052: new booking fields start at version 1 and keep their rules', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const cal = await calendar(f.pool, A);
    const row = await appointment(f.pool, A, cal, '2026-12-21T00:00:00Z', '2026-12-21T01:00:00Z', {
      staff_user_id: STAFF, price_cents: 12000, currency: 'AUD',
    });
    assert.equal(row.version, 1);
    // Price and currency go together, cents are not negative, currency is three capitals.
    await rejects(appointment(f.pool, A, cal, '2026-12-22T00:00:00Z', '2026-12-22T01:00:00Z', { price_cents: 100 }), '23514');
    await rejects(appointment(f.pool, A, cal, '2026-12-22T00:00:00Z', '2026-12-22T01:00:00Z', { price_cents: -1, currency: 'AUD' }), '23514');
    await rejects(appointment(f.pool, A, cal, '2026-12-22T00:00:00Z', '2026-12-22T01:00:00Z', { price_cents: 1, currency: 'aud' }), '23514');
    // Only a cancelled booking may say who cancelled it.
    await rejects(f.pool.query(`UPDATE chatbot_appointments SET cancelled_by = 'owner' WHERE id = $1`, [row.id]), '23514');
    await rejects(f.pool.query(`UPDATE chatbot_appointments SET status = 'cancelled', cancelled_by = 'robot' WHERE id = $1`, [row.id]), '23514');
    // A staff member that is not a user is refused; a deleted staff member leaves the booking in place.
    await rejects(appointment(f.pool, A, cal, '2026-12-23T00:00:00Z', '2026-12-23T01:00:00Z', { staff_user_id: 'nobody' }), '23503');
    await f.pool.query('DELETE FROM users WHERE id = $1', [STAFF]);
    const { rows } = await f.pool.query('SELECT staff_user_id FROM chatbot_appointments WHERE id = $1', [row.id]);
    assert.equal(rows[0].staff_user_id, null);
  } finally {
    await f.close();
  }
});

test('0052: the repeat-request ledger keeps one row per company, operation, actor and key', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const calA = await calendar(f.pool, A);
    const calB = await calendar(f.pool, B);
    const a = await appointment(f.pool, A, calA, '2026-12-24T00:00:00Z', '2026-12-24T01:00:00Z');
    const b = await appointment(f.pool, B, calB, '2026-12-24T00:00:00Z', '2026-12-24T01:00:00Z');
    const insert = (company, op, actor, key, apptId, hash = HASH) => f.pool.query(
      `INSERT INTO chatbot_booking_requests (company_id, operation, actor, idempotency_key, request_hash, appointment_id)
       VALUES ($1, $2, $3, $4, $5, $6)`, [company, op, actor, key, hash, apptId]);
    await insert(A, 'create', 'customer:1', KEY, a.id);
    await rejects(insert(A, 'create', 'customer:1', KEY, a.id), '23505');
    // Same key in another company, another operation or for another actor is a separate entry.
    await insert(B, 'create', 'customer:1', KEY, b.id);
    await insert(A, 'cancel', 'customer:1', KEY, a.id);
    await insert(A, 'create', 'customer:2', KEY, a.id);
    // Bad key, bad hash, unknown operation, and a booking from another company are refused.
    await rejects(insert(A, 'create', 'customer:3', 'short', a.id), '23514');
    await rejects(insert(A, 'create', 'customer:3', KEY, a.id, 'Z'.repeat(64)), '23514');
    await rejects(insert(A, 'refund', 'customer:3', KEY, a.id), '23514');
    await rejects(insert(A, 'create', 'customer:3', KEY, b.id), '23503');
  } finally {
    await f.close();
  }
});

test('0052: a hold lasts between 60 and 1800 seconds and must sit on its own company calendar', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const calA = await calendar(f.pool, A);
    const calB = await calendar(f.pool, B);
    const hold = (company, cal, seconds) => f.pool.query(
      `INSERT INTO chatbot_booking_holds (company_id, calendar_id, starts_at, ends_at, expires_at)
       VALUES ($1, $2, '2026-12-25T00:00:00Z', '2026-12-25T01:00:00Z', now() + make_interval(secs => $3))`,
      [company, cal, seconds]);
    await hold(A, calA, 600);
    await rejects(hold(A, calA, 30), '23514');
    await rejects(hold(A, calA, 3600), '23514');
    await rejects(hold(A, calB, 600), '23503');
  } finally {
    await f.close();
  }
});

test('0052: desk_app sees and writes only its own company booking rows', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const calA = await calendar(f.pool, A);
    const calB = await calendar(f.pool, B);
    const a = await appointment(f.pool, A, calA, '2026-12-26T00:00:00Z', '2026-12-26T01:00:00Z');
    await appointment(f.pool, B, calB, '2026-12-26T00:00:00Z', '2026-12-26T01:00:00Z');
    await f.pool.query(
      `INSERT INTO chatbot_booking_requests (company_id, operation, actor, idempotency_key, request_hash, appointment_id)
       VALUES ($1, 'create', 'customer:1', $2, $3, $4)`, [A, KEY, HASH, a.id]);
    const seen = await asTenant(f.pool, A, async (c) => {
      const out = {};
      for (const t of TABLES) {
        const { rows } = await c.query(`SELECT DISTINCT company_id::text AS company FROM ${t}`);
        out[t] = rows.map((r) => r.company);
      }
      return out;
    });
    assert.deepEqual(seen.chatbot_appointments, [A]);
    assert.deepEqual(seen.chatbot_booking_calendars, [A]);
    assert.deepEqual(seen.chatbot_booking_requests, [A]);
    // Writing a row for company B from company A's session is refused by the policy.
    await rejects(asTenant(f.pool, A, (c) => c.query(
      `INSERT INTO chatbot_booking_calendars (company_id, name) VALUES ($1, 'Sneaky')`, [B])), '42501');
    // A company A session can create its own calendar (needs the calendar_number sequence).
    await asTenant(f.pool, A, (c) => c.query(`INSERT INTO chatbot_booking_calendars (company_id, name) VALUES ($1, 'Own')`, [A]));
    // No company setting means no rows.
    const none = await asTenant(f.pool, '', (c) => c.query('SELECT count(*)::int AS n FROM chatbot_appointments'));
    assert.equal(none.rows[0].n, 0);
  } finally {
    await f.close();
  }
});

test('0052: applying the migration a second time changes nothing', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const sql = readFileSync(new URL('../../migrations/0052_chatbot_booking_tables.sql', import.meta.url), 'utf8');
    await f.pool.query(sql);
    const { rows } = await f.pool.query(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'chatbot_appointments_no_overlap'`);
    assert.equal(rows[0].n, 1);
  } finally {
    await f.close();
  }
});

test('0052: the database derives the blocked range, so a missing, empty or short range cannot bypass overlap', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const cal = await calendar(f.pool, A, 15);
    // Writer sends NULL: the range is still derived, buffer included.
    const first = await appointment(f.pool, A, cal, '2026-12-27T00:00:00Z', '2026-12-27T01:00:00Z', { blocked_range: null });
    const { rows } = await f.pool.query(
      `SELECT lower(blocked_range) = '2026-12-26T23:45:00Z'::timestamptz AS lo,
              upper(blocked_range) = '2026-12-27T01:15:00Z'::timestamptz AS hi
         FROM chatbot_appointments WHERE id = $1`, [first.id]);
    assert.deepEqual(rows[0], { lo: true, hi: true });
    // Different start, real overlap, writer sends an empty or a short range: refused.
    await rejects(appointment(f.pool, A, cal, '2026-12-27T00:30:00Z', '2026-12-27T01:30:00Z', { blocked_range: 'empty' }), '23P01');
    await rejects(appointment(f.pool, A, cal, '2026-12-27T00:30:00Z', '2026-12-27T01:30:00Z',
      { blocked_range: '[2026-12-27T01:20:00Z,2026-12-27T01:30:00Z)' }), '23P01');
    // Inside the buffer only (starts 10 minutes after the first ends): refused too.
    await rejects(appointment(f.pool, A, cal, '2026-12-27T01:10:00Z', '2026-12-27T02:00:00Z'), '23P01');
    // A writer cannot shrink the range of a stored booking either.
    await f.pool.query(`UPDATE chatbot_appointments SET blocked_range = 'empty', customer_name = 'Sam' WHERE id = $1`, [first.id]);
    const { rows: kept } = await f.pool.query('SELECT isempty(blocked_range) AS e FROM chatbot_appointments WHERE id = $1', [first.id]);
    assert.equal(kept[0].e, false);
    // Both bookings carry the 15-minute buffer, so a 30-minute gap is clear.
    await appointment(f.pool, A, cal, '2026-12-27T01:30:00Z', '2026-12-27T02:00:00Z');
  } finally {
    await f.close();
  }
});

test('0052: with the guard trigger switched off, the check constraint still refuses a NULL, empty or short range', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    const cal = await calendar(f.pool, A);
    for (const range of [null, 'empty', '[2026-12-28T00:00:00Z,2026-12-28T00:30:00Z)']) {
      await c.query('BEGIN');
      try {
        await c.query('ALTER TABLE chatbot_appointments DISABLE TRIGGER chatbot_appointments_guard');
        await rejects(c.query(
          `INSERT INTO chatbot_appointments (company_id, calendar_id, customer_name, starts_at, ends_at, blocked_range)
           VALUES ($1, $2, 'Pat', '2026-12-28T00:00:00Z', '2026-12-28T01:00:00Z', $3)`, [A, cal, range]), '23514');
      } finally {
        await c.query('ROLLBACK');
      }
    }
  } finally {
    c.release();
    await f.close();
  }
});

test('0052: staff on a booking or hold must be an active member of the same company', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const cal = await calendar(f.pool, A);
    const insert = (c, staff, start) => c.query(
      `INSERT INTO chatbot_appointments (company_id, calendar_id, customer_name, starts_at, ends_at, staff_user_id)
       VALUES ($1, $2, 'Pat', $3, $3::timestamptz + interval '1 hour', $4)`, [A, cal, start, staff]);
    const hold = (c, staff) => c.query(
      `INSERT INTO chatbot_booking_holds (company_id, calendar_id, staff_user_id, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, '2026-12-29T05:00:00Z', '2026-12-29T06:00:00Z', now() + interval '5 minutes')`, [A, cal, staff]);
    await asTenant(f.pool, A, async (c) => {
      await insert(c, STAFF, '2026-12-29T00:00:00Z');
      await hold(c, STAFF);
    });
    // Another company's staff member, a switched-off account, or a user with no membership: refused.
    await rejects(asTenant(f.pool, A, (c) => insert(c, STAFF_B, '2026-12-29T01:00:00Z')), '23514');
    await rejects(asTenant(f.pool, A, (c) => insert(c, STAFF_OFF, '2026-12-29T01:00:00Z')), '23514');
    await rejects(asTenant(f.pool, A, (c) => hold(c, STAFF_B)), '23514');
    await rejects(asTenant(f.pool, A, (c) => hold(c, STAFF_OFF)), '23514');
    // Moving an existing booking to another company's staff member is refused too.
    await rejects(asTenant(f.pool, A, async (c) => {
      const { rows } = await insert(c, STAFF, '2026-12-29T02:00:00Z').then(() =>
        c.query(`SELECT id FROM chatbot_appointments WHERE starts_at = '2026-12-29T02:00:00Z'`));
      await c.query('UPDATE chatbot_appointments SET staff_user_id = $1 WHERE id = $2', [STAFF_B, rows[0].id]);
    }), '23514');
  } finally {
    await f.close();
  }
});

test('0052: two sessions racing for overlapping times with different starts: only one booking lands', { skip: !enabled }, async () => {
  const f = await setup();
  const c1 = await f.pool.connect();
  const c2 = await f.pool.connect();
  try {
    const cal = await calendar(f.pool, A);
    const begin = async (c) => {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE desk_app');
      await c.query(`SELECT set_config('app.company_id', $1, true)`, [A]);
    };
    const book = (c, start, end) => c.query(
      `INSERT INTO chatbot_appointments (company_id, calendar_id, customer_name, starts_at, ends_at, staff_user_id)
       VALUES ($1, $2, 'Pat', $3, $4, $5)`, [A, cal, start, end, STAFF]);
    await begin(c1);
    await begin(c2);
    await book(c1, '2026-12-30T00:00:00Z', '2026-12-30T01:00:00Z');
    const second = book(c2, '2026-12-30T00:30:00Z', '2026-12-30T01:30:00Z');
    second.catch(() => {});
    await c1.query('COMMIT');
    await rejects(second, '23P01');
    await c2.query('ROLLBACK');
    const { rows } = await f.pool.query(`SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id = $1`, [A]);
    assert.equal(rows[0].n, 1);
  } finally {
    c1.release();
    c2.release();
    await f.close();
  }
});

test('0052: the down file refuses to drop booking tables that still hold rows', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    await calendar(f.pool, A);
    const down = readFileSync(new URL('../../migrations/0052_chatbot_booking_tables.down.sql', import.meta.url), 'utf8');
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows } = await f.pool.query(`SELECT to_regclass('public.chatbot_booking_calendars') IS NOT NULL AS kept`);
    assert.equal(rows[0].kept, true);
  } finally {
    c.release();
    await f.close();
  }
});

/* ---------- booking service on the Drizzle storage ---------- */

const NOW = new Date('2026-12-14T00:00:00Z');
const EVERY_DAY = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [
    d,
    { enabled: true, start: '00:00', end: '23:59' },
  ]),
);
const REQ_KEY = 'req-0001-abcdef';
const USER = 'user:staff-1';
const T1 = '2026-12-15T01:00:00.000Z';
const T2 = '2026-12-15T03:00:00.000Z';
const T3 = '2026-12-15T05:00:00.000Z';

async function serviceSetup() {
  const f = await setup();
  const pool = f.pool;
  const storage = createDrizzleBookingStorage({ db: drizzle(pool), now: () => NOW });
  const service = createBookingService({ storage, now: () => NOW, enabled: true });
  return { pool, service, close: f.close };
}

async function serviceCalendar(service, company = A) {
  return service.createCalendar(company, {
    name: 'Front desk', timezone: 'Australia/Melbourne', availability: EVERY_DAY, buffer_minutes: 0,
  });
}

const body = (calendarId, start, end) => ({
  calendar_id: calendarId, customer_name: 'Sam', customer_email: 'sam@example.com', starts_at: start, ends_at: end,
});

async function rejectsStatus(promise, status) {
  await assert.rejects(promise, (e) => e.status === status, `expected status ${status}`);
}

test('0052 ledger: a repeated create key returns the first booking and writes one ledger row', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    const first = await f.service.book(A, body(cal.id, T1, T2), { idempotencyKey: REQ_KEY, actor: USER });
    const again = await f.service.book(A, body(cal.id, T1, T2), { idempotencyKey: REQ_KEY, actor: USER });
    assert.equal(again.id, first.id);
    assert.equal(first.version, 1);
    await rejectsStatus(f.service.book(A, body(cal.id, T2, T3), { idempotencyKey: REQ_KEY, actor: USER }), 409);
    const { rows } = await f.pool.query('SELECT count(*)::int AS n FROM chatbot_appointments');
    assert.equal(rows[0].n, 1);
    const ledger = await f.pool.query('SELECT operation, actor, appointment_id FROM chatbot_booking_requests');
    assert.deepEqual(ledger.rows, [{ operation: 'create', actor: USER, appointment_id: first.id }]);
    // Same key in another company is separate.
    const calB = await serviceCalendar(f.service, B);
    const other = await f.service.book(B, body(calB.id, T1, T2), { idempotencyKey: REQ_KEY, actor: USER });
    assert.notEqual(other.id, first.id);
  } finally {
    await f.close();
  }
});

test('0052 ledger: two concurrent creates with one key make one booking', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    const opts = { idempotencyKey: REQ_KEY, actor: USER };
    const [x, y] = await Promise.all([
      f.service.book(A, body(cal.id, T1, T2), opts),
      f.service.book(A, body(cal.id, T1, T2), opts),
    ]);
    assert.equal(x.id, y.id);
    const { rows } = await f.pool.query('SELECT count(*)::int AS n FROM chatbot_appointments');
    assert.equal(rows[0].n, 1);
  } finally {
    await f.close();
  }
});

test('0052 ledger: version checks and who cancelled are stored', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    const booked = await f.service.book(A, body(cal.id, T1, T2));
    const moved = await f.service.reschedule(A, booked.id, { starts_at: T2, ends_at: T3 }, { expectedVersion: 1 });
    assert.equal(moved.version, 2);
    await rejectsStatus(f.service.reschedule(A, booked.id, { starts_at: T1, ends_at: T2 }, { expectedVersion: 1 }), 409);
    await rejectsStatus(f.service.cancel(A, booked.id, null, { expectedVersion: 1 }), 409);
    const opts = { by: 'customer', expectedVersion: 2, idempotencyKey: REQ_KEY, actor: USER };
    const cancelled = await f.service.cancel(A, booked.id, 'Changed plans', opts);
    assert.equal(cancelled.version, 3);
    assert.equal(cancelled.cancelledBy, 'customer');
    const again = await f.service.cancel(A, booked.id, 'Changed plans', opts);
    assert.equal(again.version, 3);
    const { rows } = await f.pool.query(
      'SELECT status, version, cancelled_by, cancelled_at IS NOT NULL AS has_time FROM chatbot_appointments WHERE id = $1',
      [booked.id]);
    assert.deepEqual(rows[0], { status: 'cancelled', version: 3, cancelled_by: 'customer', has_time: true });
  } finally {
    await f.close();
  }
});

/* ---------- staff and server-side prices (#630) ---------- */

async function addService(pool, company, extra = {}) {
  const row = { name: 'Clean', pricing_mode: 'fixed', rate_cents: 12000, currency: 'AUD', duration_minutes: 60, active: true, ...extra };
  const { rows } = await pool.query(
    `INSERT INTO business_services (company_id, name, pricing_mode, rate_cents, currency, duration_minutes, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [company, row.name, row.pricing_mode, row.rate_cents, row.currency, row.duration_minutes, row.active]);
  return rows[0].id;
}

const priced = (calendarId, start, end, extra) => ({ ...body(calendarId, start, end), ...extra });
const T1_END = '2026-12-15T02:00:00.000Z';

test('0052 price: the booking price comes from the company catalogue', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    await f.pool.query('DELETE FROM business_services');
    // business_services has a foreign key to companies (0014). Other test files may not have added A and B yet.
    await f.pool.query(
      'INSERT INTO companies (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING', [A, 'Company A', B, 'Company B']);
    const fixed = await addService(f.pool, A);
    const hourly = await addService(f.pool, A, { pricing_mode: 'hourly', rate_cents: 9000 });
    const retired = await addService(f.pool, A, { active: false });
    const other = await addService(f.pool, B, { rate_cents: 1 });
    const cal = await serviceCalendar(f.service);
    const booked = await f.service.book(A, priced(cal.id, T1, T1_END, { service_id: fixed }));
    assert.equal(booked.priceCents, 12000);
    const { rows } = await f.pool.query('SELECT price_cents, currency FROM chatbot_appointments WHERE id = $1', [booked.id]);
    assert.deepEqual(rows[0], { price_cents: 12000, currency: 'AUD' });
    const half = await f.service.book(A, priced(cal.id, T2, '2026-12-15T03:30:00.000Z', { service_id: hourly }));
    assert.equal(half.priceCents, 4500);
    await rejectsStatus(f.service.book(A, priced(cal.id, T3, '2026-12-15T06:00:00.000Z', { service_id: retired })), 422);
    await rejectsStatus(f.service.book(A, priced(cal.id, T3, '2026-12-15T06:00:00.000Z', { service_id: other })), 404);
  } finally {
    // Bookings name their service (0053), so clear them before the catalogue.
    await f.pool.query(`TRUNCATE ${TABLES.join(', ')} CASCADE`);
    await f.pool.query('DELETE FROM business_services');
    await f.close();
  }
});

test('0052 staff: only active staff of the same company can be booked', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    const booked = await f.service.book(A, priced(cal.id, T1, T1_END, { staff_user_id: STAFF }));
    assert.equal(booked.staffUserId, STAFF);
    await rejectsStatus(f.service.book(A, priced(cal.id, T2, T3, { staff_user_id: STAFF_B })), 422);
    await rejectsStatus(f.service.book(A, priced(cal.id, T2, T3, { staff_user_id: STAFF_OFF })), 422);
  } finally {
    await f.close();
  }
});

test('0052 staff: two calendars, one staff member, concurrent bookings: one wins', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const front = await serviceCalendar(f.service);
    const van = await serviceCalendar(f.service);
    const results = await Promise.allSettled([
      f.service.book(A, priced(front.id, T1, T1_END, { staff_user_id: STAFF })),
      f.service.book(A, priced(van.id, '2026-12-15T01:30:00.000Z', '2026-12-15T02:30:00.000Z', { staff_user_id: STAFF })),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const lost = results.find((r) => r.status === 'rejected');
    assert.equal(lost.reason.status, 409);
    const { rows } = await f.pool.query(
      `SELECT count(*)::int AS n FROM chatbot_appointments WHERE staff_user_id = $1 AND status = 'confirmed'`, [STAFF]);
    assert.equal(rows[0].n, 1);
    // A move onto the other booking's time on the other calendar is refused too.
    const winner = results.find((r) => r.status === 'fulfilled').value;
    const spare = await f.service.book(A, priced(winner.calendarId === front.id ? van.id : front.id, T3, '2026-12-15T06:00:00.000Z', { staff_user_id: STAFF }));
    await rejectsStatus(f.service.reschedule(A, spare.id, { starts_at: winner.startsAt.toISOString(), ends_at: winner.endsAt.toISOString() }), 409);
  } finally {
    await f.close();
  }
});

test('0052 staff: availability leaves out the staff member\'s bookings on other calendars', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const front = await serviceCalendar(f.service);
    const van = await serviceCalendar(f.service);
    await f.service.book(A, priced(van.id, T1, T1_END, { staff_user_id: STAFF }));
    const range = { from: '2026-12-15T00:00:00.000Z', to: '2026-12-15T08:00:00.000Z', duration_minutes: 60 };
    const all = await f.service.getAvailability(A, front.id, range);
    assert.ok(all.slots.some((s) => s.start === T1));
    const staff = await f.service.getAvailability(A, front.id, { ...range, staff_user_id: STAFF });
    assert.ok(!staff.slots.some((s) => s.start === T1));
    assert.deepEqual(staff.busy, [{ start: T1, end: T1_END }]);
  } finally {
    await f.close();
  }
});

/* ---------- 0053: the booking keeps its catalogue service and version ---------- */

test('0053: a booking keeps the service and version that priced it, and they never change', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    await f.pool.query('DELETE FROM business_services');
    await f.pool.query(
      'INSERT INTO companies (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING', [A, 'Company A', B, 'Company B']);
    const fixed = await addService(f.pool, A);
    const other = await addService(f.pool, B);
    const cal = await serviceCalendar(f.service);
    const first = await f.service.book(A, priced(cal.id, T1, T1_END, { service_id: fixed }));
    assert.equal(first.serviceId, fixed);
    assert.equal(first.serviceVersion, 1);
    // A later catalogue change is a new version. New bookings carry it; the earlier booking keeps version 1.
    await f.pool.query('UPDATE business_services SET version = 2 WHERE id = $1', [fixed]);
    const second = await f.service.book(A, priced(cal.id, T2, '2026-12-15T04:00:00.000Z', { service_id: fixed }));
    assert.equal(second.serviceVersion, 2);
    const { rows } = await f.pool.query(
      'SELECT service_id::text AS service_id, service_version FROM chatbot_appointments WHERE id = $1', [first.id]);
    assert.deepEqual(rows[0], { service_id: fixed, service_version: 1 });

    // Moving and cancelling still work, and keep the snapshot.
    const moved = await f.service.reschedule(A, first.id, { starts_at: T3, ends_at: '2026-12-15T06:00:00.000Z' });
    assert.equal(moved.serviceId, fixed);
    assert.equal(moved.serviceVersion, 1);
    const cancelled = await f.service.cancel(A, second.id);
    assert.equal(cancelled.serviceVersion, 2);

    // The snapshot cannot be edited, and a service cannot be added to a booking afterwards.
    await rejects(f.pool.query('UPDATE chatbot_appointments SET service_version = 9 WHERE id = $1', [first.id]), '23514');
    await rejects(f.pool.query('UPDATE chatbot_appointments SET price_cents = 1 WHERE id = $1', [first.id]), '23514');
    await rejects(f.pool.query('UPDATE chatbot_appointments SET service_id = NULL, service_version = NULL WHERE id = $1', [first.id]), '23514');
    const plain = await f.service.book(A, priced(cal.id, '2026-12-15T07:00:00.000Z', '2026-12-15T08:00:00.000Z', {}));
    assert.equal(plain.serviceId, null);
    await rejects(f.pool.query(
      `UPDATE chatbot_appointments SET service_id = $2, service_version = 1, price_cents = 12000, currency = 'AUD' WHERE id = $1`,
      [plain.id, fixed]), '23514');

    // Direct rows: the pair, the price and the company must line up.
    const raw = await calendar(f.pool, A);
    const at = (h) => [`2026-12-16T0${h}:00:00Z`, `2026-12-16T0${h}:30:00Z`];
    await rejects(appointment(f.pool, A, raw, ...at(1), { service_id: fixed, price_cents: 100, currency: 'AUD' }), '23514');
    await rejects(appointment(f.pool, A, raw, ...at(2), { service_id: fixed, service_version: 1 }), '23514');
    await rejects(appointment(f.pool, A, raw, ...at(3), { service_id: other, service_version: 1, price_cents: 100, currency: 'AUD' }), '23503');
    await rejects(appointment(f.pool, A, raw, ...at(4), { service_id: fixed, service_version: 0, price_cents: 100, currency: 'AUD' }), '23514');
  } finally {
    await f.pool.query(`TRUNCATE ${TABLES.join(', ')} CASCADE`);
    await f.pool.query('DELETE FROM business_services');
    await f.close();
  }
});

test('0053: applying it twice changes nothing, and the down file refuses while bookings name a service', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    const up = readFileSync(new URL('../../migrations/0053_chatbot_booking_service_link.sql', import.meta.url), 'utf8');
    await c.query(up);
    await f.pool.query(
      'INSERT INTO companies (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [A, 'Company A']);
    await f.pool.query('DELETE FROM business_services');
    const svc = await addService(f.pool, A);
    const cal = await calendar(f.pool, A);
    await appointment(f.pool, A, cal, '2026-12-16T01:00:00Z', '2026-12-16T02:00:00Z',
      { service_id: svc, service_version: 1, price_cents: 12000, currency: 'AUD' });
    const down = readFileSync(new URL('../../migrations/0053_chatbot_booking_service_link.down.sql', import.meta.url), 'utf8');
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows } = await f.pool.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_name = 'chatbot_appointments' AND column_name IN ('service_id', 'service_version')`);
    assert.equal(rows[0].n, 2);
  } finally {
    c.release();
    await f.pool.query(`TRUNCATE ${TABLES.join(', ')} CASCADE`);
    await f.pool.query('DELETE FROM business_services');
    await f.close();
  }
});

/* ---------- 0056: staff weekly hours and time off ---------- */

const TUESDAY_9_TO_5 = JSON.stringify({ tuesday: { enabled: true, start: '09:00', end: '17:00' } });

test('0056: desk_app writes hours and time off only for active staff of its own company', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const hours = (c, staff) => c.query(
      `INSERT INTO chatbot_booking_staff_hours (company_id, staff_user_id, timezone, availability)
       VALUES ($1, $2, 'Australia/Melbourne', $3::jsonb)`, [A, staff, TUESDAY_9_TO_5]);
    const away = (c, staff, start = '2026-12-29T00:00:00Z', end = '2026-12-29T08:00:00Z') => c.query(
      `INSERT INTO chatbot_booking_staff_time_off (company_id, staff_user_id, starts_at, ends_at) VALUES ($1, $2, $3, $4)`,
      [A, staff, start, end]);
    await asTenant(f.pool, A, async (c) => {
      await hours(c, STAFF);
      await away(c, STAFF);
    });
    for (const staff of [STAFF_B, STAFF_OFF]) {
      await rejects(asTenant(f.pool, A, (c) => hours(c, staff)), '23514');
      await rejects(asTenant(f.pool, A, (c) => away(c, staff)), '23514');
    }
    // The owner of a row never changes, and ranges and shapes are checked.
    await rejects(asTenant(f.pool, A, async (c) => {
      await hours(c, STAFF);
      await c.query('UPDATE chatbot_booking_staff_hours SET staff_user_id = $1', [STAFF_OFF]);
    }), '23514');
    await rejects(asTenant(f.pool, A, async (c) => {
      await away(c, STAFF);
      await c.query('UPDATE chatbot_booking_staff_time_off SET company_id = $1', [B]);
    }), '23514');
    await rejects(asTenant(f.pool, A, (c) => away(c, STAFF, '2026-12-29T08:00:00Z', '2026-12-29T08:00:00Z')), '23514');
    await rejects(asTenant(f.pool, A, (c) => away(c, STAFF, '2026-01-01T00:00:00Z', '2027-01-03T00:00:00Z')), '23514');
    await rejects(asTenant(f.pool, A, (c) => c.query(
      `INSERT INTO chatbot_booking_staff_hours (company_id, staff_user_id, timezone, availability)
       VALUES ($1, $2, 'Australia/Melbourne', '[]'::jsonb)`, [A, STAFF])), '23514');
  } finally {
    await f.close();
  }
});

test('0056: each company sees only its own staff hours and time off', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    await f.pool.query(
      `INSERT INTO chatbot_booking_staff_hours (company_id, staff_user_id, timezone, availability)
       VALUES ($1, $2, 'Australia/Melbourne', $3::jsonb)`, [A, STAFF, TUESDAY_9_TO_5]);
    await f.pool.query(
      `INSERT INTO chatbot_booking_staff_time_off (company_id, staff_user_id, starts_at, ends_at)
       VALUES ($1, $2, '2026-12-29T00:00:00Z', '2026-12-29T08:00:00Z')`, [A, STAFF]);
    const count = (c, table) => c.query(`SELECT count(*)::int AS n FROM ${table}`).then((r) => r.rows[0].n);
    await asTenant(f.pool, B, async (c) => {
      assert.equal(await count(c, 'chatbot_booking_staff_hours'), 0);
      assert.equal(await count(c, 'chatbot_booking_staff_time_off'), 0);
      const del = await c.query('DELETE FROM chatbot_booking_staff_time_off');
      assert.equal(del.rowCount, 0);
    });
    await asTenant(f.pool, A, async (c) => {
      assert.equal(await count(c, 'chatbot_booking_staff_hours'), 1);
      assert.equal(await count(c, 'chatbot_booking_staff_time_off'), 1);
    });
  } finally {
    await f.close();
  }
});

test('0056 service: staff hours and time off shape availability and bookings on the Drizzle storage', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    // T1 is 12:00 on Tuesday 15 December in Melbourne; 07:00Z is 18:00.
    const evening = ['2026-12-15T07:00:00.000Z', '2026-12-15T08:00:00.000Z'];
    const first = await f.service.setStaffHours(A, STAFF, { timezone: 'Australia/Melbourne', availability: JSON.parse(TUESDAY_9_TO_5) });
    assert.equal(first.version, 1);
    const second = await f.service.setStaffHours(A, STAFF, { timezone: 'Australia/Melbourne', availability: JSON.parse(TUESDAY_9_TO_5) }, { expectedVersion: 1 });
    assert.equal(second.version, 2);
    await rejectsStatus(f.service.setStaffHours(A, STAFF, { timezone: 'Australia/Melbourne', availability: {} }, { expectedVersion: 1 }), 409);
    assert.equal((await f.service.getStaffHours(A, STAFF)).version, 2);

    await rejectsStatus(f.service.book(A, { ...body(cal.id, ...evening), staff_user_id: STAFF }), 422);
    const range = { from: '2026-12-14T13:00:00.000Z', to: '2026-12-15T13:00:00.000Z', duration_minutes: 60 };
    const free = await f.service.getAvailability(A, cal.id, { ...range, staff_user_id: STAFF });
    assert.equal(free.slots[0].start, '2026-12-14T22:00:00.000Z');
    assert.equal(free.slots.at(-1).start, '2026-12-15T05:00:00.000Z');

    const { timeOff } = await f.service.addTimeOff(A, STAFF, { starts_at: T1, ends_at: T3, reason: 'Training' });
    await rejectsStatus(f.service.book(A, { ...body(cal.id, T2, T3), staff_user_id: STAFF }), 422);
    const after = await f.service.getAvailability(A, cal.id, { ...range, staff_user_id: STAFF });
    assert.ok(!after.slots.some((s) => s.start === T1 || s.start === T2));
    assert.equal((await f.service.listTimeOff(B, STAFF, range)).length, 0);
    assert.equal(await f.service.removeTimeOff(B, STAFF, timeOff.id), false);
    assert.equal(await f.service.removeTimeOff(A, STAFF, timeOff.id), true);
    await f.service.book(A, { ...body(cal.id, T2, T3), staff_user_id: STAFF });
    assert.equal(await f.service.clearStaffHours(A, STAFF), true);
    await f.service.book(A, { ...body(cal.id, ...evening), staff_user_id: STAFF });
  } finally {
    await f.close();
  }
});

test('0056 service: time off and a booking racing for the same hour never both slip through', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    for (let round = 0; round < 5; round += 1) {
      const start = new Date(Date.parse(T1) + round * 24 * 3_600_000);
      const end = new Date(start.getTime() + 3_600_000);
      const [away, booked] = await Promise.allSettled([
        f.service.addTimeOff(A, STAFF, { starts_at: start.toISOString(), ends_at: end.toISOString() }),
        f.service.book(A, { ...body(cal.id, start.toISOString(), end.toISOString()), staff_user_id: STAFF }),
      ]);
      assert.equal(away.status, 'fulfilled');
      if (booked.status === 'fulfilled') {
        // The booking landed first, so the time off reports it for the owner to move.
        assert.deepEqual(away.value.overlappingBookings.map((b) => b.id), [booked.value.id]);
      } else {
        assert.ok([409, 422].includes(booked.reason.status), `unexpected ${booked.reason.status}`);
        assert.deepEqual(away.value.overlappingBookings, []);
      }
    }
  } finally {
    await f.close();
  }
});

test('0056: applying it twice changes nothing, and the down file refuses while rows are stored', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    const up = readFileSync(new URL('../../migrations/0056_chatbot_booking_staff_hours.sql', import.meta.url), 'utf8');
    await c.query(up);
    const { rows: policies } = await f.pool.query(
      `SELECT count(*)::int AS n FROM pg_policies
       WHERE tablename IN ('chatbot_booking_staff_hours', 'chatbot_booking_staff_time_off') AND policyname LIKE '%_tenant_boundary'`);
    assert.equal(policies[0].n, 2);
    await f.pool.query(
      `INSERT INTO chatbot_booking_staff_time_off (company_id, staff_user_id, starts_at, ends_at)
       VALUES ($1, $2, '2026-12-29T00:00:00Z', '2026-12-29T08:00:00Z')`, [A, STAFF]);
    const down = readFileSync(new URL('../../migrations/0056_chatbot_booking_staff_hours.down.sql', import.meta.url), 'utf8');
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows } = await f.pool.query(`SELECT to_regclass('public.chatbot_booking_staff_time_off') IS NOT NULL AS kept`);
    assert.equal(rows[0].kept, true);
  } finally {
    c.release();
    await f.close();
  }
});

/* ---------- 0086: minimum booking notice and owner edits of calendar settings ---------- */

test('0086: existing calendars keep 0 notice at version 1, and the limits hold for desk_app', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const id = await calendar(f.pool, A);
    const { rows } = await f.pool.query('SELECT min_notice_minutes, version FROM chatbot_booking_calendars WHERE id = $1', [id]);
    assert.deepEqual(rows[0], { min_notice_minutes: 0, version: 1 });
    const { rows: step } = await f.pool.query('SELECT slot_interval_minutes FROM chatbot_booking_calendars WHERE id = $1', [id]);
    assert.equal(step[0].slot_interval_minutes, null);
    await asTenant(f.pool, A, async (c) => {
      await c.query('SAVEPOINT s');
      await rejects(c.query('UPDATE chatbot_booking_calendars SET min_notice_minutes = 43201 WHERE id = $1', [id]), '23514');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await rejects(c.query('UPDATE chatbot_booking_calendars SET slot_interval_minutes = 4 WHERE id = $1', [id]), '23514');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await rejects(c.query('UPDATE chatbot_booking_calendars SET version = 0 WHERE id = $1', [id]), '23514');
    });
    // Company B cannot see or edit company A's calendar.
    await asTenant(f.pool, B, async (c) => {
      const r = await c.query('UPDATE chatbot_booking_calendars SET min_notice_minutes = 60 WHERE id = $1', [id]);
      assert.equal(r.rowCount, 0);
    });
  } finally {
    await f.close();
  }
});

test('0086 service: an owner edit bumps the version, a stale edit is refused, and notice shapes free times', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    assert.equal(cal.version, 1);
    assert.equal(cal.minNoticeMinutes, 0);
    const settings = {
      name: 'Front desk', timezone: 'Australia/Melbourne', availability: EVERY_DAY, buffer_minutes: 0,
      min_notice_minutes: 1440, expected_version: 1,
    };
    const updated = await f.service.updateCalendar(A, cal.id, settings);
    assert.equal(updated.version, 2);
    assert.equal(updated.minNoticeMinutes, 1440);
    await rejectsStatus(f.service.updateCalendar(A, cal.id, settings), 409);
    await rejectsStatus(f.service.updateCalendar(B, cal.id, { ...settings, expected_version: 2 }), 404);
    // NOW plus one day: nothing sooner is offered or bookable.
    const earliest = NOW.getTime() + 1440 * 60_000;
    const free = await f.service.getAvailability(A, cal.id, {
      from: NOW.toISOString(), to: new Date(NOW.getTime() + 3 * 86_400_000).toISOString(), duration_minutes: 60,
    });
    assert.ok(free.slots.length > 0);
    assert.ok(free.slots.every((s) => new Date(s.start).getTime() >= earliest));
    const soon = new Date(NOW.getTime() + 2 * 3_600_000).toISOString();
    const soonEnd = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();
    await rejectsStatus(f.service.book(A, body(cal.id, soon, soonEnd)), 422);
    const later = new Date(earliest + 3_600_000).toISOString();
    const laterEnd = new Date(earliest + 2 * 3_600_000).toISOString();
    const ok = await f.service.book(A, body(cal.id, later, laterEnd));
    assert.equal(ok.status, 'confirmed');
  } finally {
    await f.close();
  }
});

test('0086: applying it twice changes nothing, and the down file refuses while a calendar uses notice or an interval', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    const up = readFileSync(new URL('../../migrations/0086_booking_calendar_settings.sql', import.meta.url), 'utf8');
    await c.query(up);
    const id = await calendar(f.pool, A);
    await f.pool.query('UPDATE chatbot_booking_calendars SET min_notice_minutes = 120 WHERE id = $1', [id]);
    const down = readFileSync(new URL('../../migrations/0086_booking_calendar_settings.down.sql', import.meta.url), 'utf8');
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows } = await f.pool.query('SELECT min_notice_minutes FROM chatbot_booking_calendars WHERE id = $1', [id]);
    assert.equal(rows[0].min_notice_minutes, 120);
    await f.pool.query('UPDATE chatbot_booking_calendars SET min_notice_minutes = 0, slot_interval_minutes = 30 WHERE id = $1', [id]);
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows: interval } = await f.pool.query('SELECT slot_interval_minutes FROM chatbot_booking_calendars WHERE id = $1', [id]);
    assert.equal(interval[0].slot_interval_minutes, 30);
  } finally {
    c.release();
    await f.close();
  }
});

/* ---------- holds (0052 table): hold a time while a customer finishes booking ---------- */

test('holds service: a live hold blocks others, the booking with it takes the time, and it cannot be reused', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    const held = await f.service.holdSlot(A, { calendar_id: cal.id, starts_at: T1, ends_at: T2 });
    await rejectsStatus(f.service.book(A, body(cal.id, T1, T2)), 409);
    await rejectsStatus(f.service.holdSlot(A, { calendar_id: cal.id, starts_at: T1, ends_at: T2 }), 409);
    const free = await f.service.getAvailability(A, cal.id, { from: T1, to: T3, duration_minutes: 60 });
    assert.ok(!free.slots.some((s) => s.start === T1));
    const booked = await f.service.book(A, { ...body(cal.id, T1, T2), hold_id: held.id });
    assert.equal(booked.status, 'confirmed');
    const { rows } = await f.pool.query('SELECT released_at FROM chatbot_booking_holds WHERE id = $1', [held.id]);
    assert.ok(rows[0].released_at, 'the booking released the hold');
    await rejectsStatus(f.service.book(A, { ...body(cal.id, T2, T3), hold_id: held.id }), 409);
    // Company B cannot see or release company A's hold.
    const other = await f.service.holdSlot(A, { calendar_id: cal.id, starts_at: T2, ends_at: T3 });
    assert.equal(await f.service.releaseHold(B, other.id), false);
    assert.equal(await f.service.releaseHold(A, other.id), true);
  } finally {
    await f.close();
  }
});

test('holds service: a hold and a booking racing for the same hour never both land', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    for (let round = 0; round < 5; round += 1) {
      const start = new Date(Date.parse(T1) + round * 3 * 3_600_000).toISOString();
      const end = new Date(Date.parse(start) + 3_600_000).toISOString();
      const results = await Promise.allSettled([
        f.service.holdSlot(A, { calendar_id: cal.id, starts_at: start, ends_at: end }),
        f.service.book(A, body(cal.id, start, end)),
        f.service.holdSlot(A, { calendar_id: cal.id, starts_at: start, ends_at: end }),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, `round ${round}: exactly one wins`);
    }
  } finally {
    await f.close();
  }
});

// 0088 (#706 booking side): repeating cleans. Tuesday 2027-03-23 09:00 Melbourne is 2027-03-22T22:00Z.
const SERIES_FIRST = '2027-03-22T22:00:00.000Z';
const seriesBody = (calendarId, extra = {}) => ({
  ...body(calendarId, SERIES_FIRST, '2027-03-23T00:00:00.000Z'), repeat_every: 'week', repeat_count: 4, ...extra,
});

test('0088: series columns keep their rules for desk_app, and the ledger accepts series keys', { skip: !enabled }, async () => {
  const f = await setup();
  try {
    const cal = await calendar(f.pool, A);
    await asTenant(f.pool, A, async (c) => {
      const one = await appointment(c, A, cal, T1, T2, { series_id: 's-1', series_index: 1 });
      assert.ok(one.id);
      await c.query('SAVEPOINT s');
      await rejects(appointment(c, A, cal, T2, T3, { series_id: 's-1', series_index: 1 }), '23505');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await rejects(appointment(c, A, cal, T2, T3, { series_id: 's-1' }), '23514');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await rejects(appointment(c, A, cal, T2, T3, { series_id: 's-1', series_index: 53 }), '23514');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await c.query(
        `INSERT INTO chatbot_booking_requests (company_id, operation, actor, idempotency_key, request_hash, appointment_id)
         VALUES ($1, 'series', 'user:x', $2, $3, $4)`, [A, KEY, HASH, one.id]);
    });
  } finally {
    await f.close();
  }
});

test('0088 service: a series books every visit at the same local time, or nothing when one clashes', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service);
    await f.service.book(A, body(cal.id, '2027-04-05T23:30:00.000Z', '2027-04-06T00:30:00.000Z'));
    await assert.rejects(f.service.bookSeries(A, seriesBody(cal.id)), (e) => e.status === 409 && /visit 3\b/.test(e.message));
    const { rows: none } = await f.pool.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE series_id IS NOT NULL');
    assert.equal(none[0].n, 0);

    const options = { idempotencyKey: 'series-0001-key', actor: USER };
    const made = await f.service.bookSeries(A, seriesBody(cal.id, { starts_at: '2027-03-23T03:00:00.000Z', ends_at: '2027-03-23T04:00:00.000Z' }), options);
    assert.deepEqual(made.appointments.map((a) => a.seriesIndex), [1, 2, 3, 4]);
    assert.deepEqual(made.appointments.map((a) => a.startsAt.toISOString()), [
      '2027-03-23T03:00:00.000Z', '2027-03-30T03:00:00.000Z', '2027-04-06T04:00:00.000Z', '2027-04-13T04:00:00.000Z',
    ]);
    const again = await f.service.bookSeries(A, seriesBody(cal.id, { starts_at: '2027-03-23T03:00:00.000Z', ends_at: '2027-03-23T04:00:00.000Z' }), options);
    assert.equal(again.seriesId, made.seriesId);
    const { rows: ledger } = await f.pool.query(`SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE operation = 'series'`);
    assert.equal(ledger[0].n, 1);
    const cancelled = await f.service.cancelSeries(A, made.seriesId, null, { fromVisit: 2 });
    assert.deepEqual(cancelled.map((a) => a.seriesIndex), [2, 3, 4]);
    await rejectsStatus(f.service.listSeries(B, made.seriesId), 404);
  } finally {
    await f.close();
  }
});

test('0088 service: two series racing for the same times: one lands whole, the other books nothing', { skip: !enabled }, async () => {
  for (let round = 0; round < 3; round += 1) {
    const f = await serviceSetup();
    try {
      const cal = await serviceCalendar(f.service);
      const results = await Promise.allSettled([
        f.service.bookSeries(A, seriesBody(cal.id)),
        f.service.bookSeries(A, seriesBody(cal.id, { customer_name: 'Lee' })),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, `round ${round}`);
      assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
      const { rows } = await f.pool.query('SELECT count(*)::int AS n, count(DISTINCT series_id)::int AS s FROM chatbot_appointments');
      assert.deepEqual(rows[0], { n: 4, s: 1 });
    } finally {
      await f.close();
    }
  }
});

test('0088: applying it twice changes nothing, and the down file refuses while series rows or receipts exist', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  try {
    const up = readFileSync(new URL('../../migrations/0088_booking_series.sql', import.meta.url), 'utf8');
    await c.query(up);
    const cal = await calendar(f.pool, A);
    const one = await appointment(f.pool, A, cal, T1, T2, { series_id: 's-2', series_index: 1 });
    const down = readFileSync(new URL('../../migrations/0088_booking_series.down.sql', import.meta.url), 'utf8');
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    await f.pool.query('UPDATE chatbot_appointments SET series_id = NULL, series_index = NULL WHERE id = $1', [one.id]);
    await f.pool.query(
      `INSERT INTO chatbot_booking_requests (company_id, operation, actor, idempotency_key, request_hash, appointment_id)
       VALUES ($1, 'series', 'user:x', $2, $3, $4)`, [A, KEY, HASH, one.id]);
    await rejects(c.query(down), '55000');
    await c.query('ROLLBACK');
    const { rows } = await f.pool.query(`SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE operation = 'series'`);
    assert.equal(rows[0].n, 1);
  } finally {
    c.release();
    await f.close();
  }
});

test('0088: rollback waits for an in-flight series and refuses after its commit', { skip: !enabled }, async () => {
  const f = await setup();
  const writer = await f.pool.connect();
  const rollback = await f.pool.connect();
  const up = readFileSync(new URL('../../migrations/0088_booking_series.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../../migrations/0088_booking_series.down.sql', import.meta.url), 'utf8');
  let pending;
  try {
    const cal = await calendar(f.pool, A);
    await writer.query('BEGIN');
    const row = await appointment(writer, A, cal, T1, T2, { series_id: 'in-flight', series_index: 1 });
    await rollback.query("SET statement_timeout = '15s'");
    const pid = (await rollback.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    // Start rollback while the new series is still invisible to other transactions.
    pending = rollback.query(down).then(() => null, (e) => e);
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const { rows } = await f.pool.query('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]);
      if (rows[0].blocked) { blocked = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(blocked, 'rollback must wait for the writer');
    await writer.query('COMMIT');
    const error = await pending;
    assert.equal(error?.code, '55000');
    await rollback.query('ROLLBACK');
    const { rows } = await f.pool.query('SELECT series_id, series_index FROM chatbot_appointments WHERE id = $1', [row.id]);
    assert.deepEqual(rows[0], { series_id: 'in-flight', series_index: 1 });
  } finally {
    await writer.query('ROLLBACK');
    if (pending) await pending;
    await rollback.query('ROLLBACK');
    await rollback.query('RESET statement_timeout');
    // Restore the disposable schema in case an unsafe down migration unexpectedly succeeded.
    await rollback.query(up);
    writer.release();
    rollback.release();
    await f.close();
  }
});

test('0088: clean down and reapply preserve ordinary booking and receipt', { skip: !enabled }, async () => {
  const f = await setup();
  const c = await f.pool.connect();
  const up = readFileSync(new URL('../../migrations/0088_booking_series.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../../migrations/0088_booking_series.down.sql', import.meta.url), 'utf8');
  try {
    const cal = await calendar(f.pool, A);
    const one = await appointment(f.pool, A, cal, T1, T2);
    await f.pool.query(
      `INSERT INTO chatbot_booking_requests (company_id, operation, actor, idempotency_key, request_hash, appointment_id)
       VALUES ($1, 'create', 'user:x', $2, $3, $4)`, [A, KEY, HASH, one.id]);
    await c.query(down);
    const { rows: remaining } = await c.query(
      `SELECT a.id, r.operation FROM chatbot_appointments a
       JOIN chatbot_booking_requests r ON r.appointment_id = a.id WHERE a.id = $1`, [one.id]);
    assert.deepEqual(remaining, [{ id: one.id, operation: 'create' }]);
    const { rows: removed } = await c.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_schema='public' AND table_name='chatbot_appointments' AND column_name IN ('series_id', 'series_index')`);
    assert.equal(removed[0].n, 0);
    await c.query(up);
    await c.query(up);
    const { rows: restored } = await c.query('SELECT series_id, series_index FROM chatbot_appointments WHERE id=$1', [one.id]);
    assert.deepEqual(restored, [{ series_id: null, series_index: null }]);
    const { rows: receipt } = await c.query('SELECT operation FROM chatbot_booking_requests WHERE appointment_id=$1', [one.id]);
    assert.deepEqual(receipt, [{ operation: 'create' }]);
    const { rows: index } = await c.query("SELECT to_regclass('public.chatbot_appointments_series_uidx') IS NOT NULL AS present");
    assert.equal(index[0].present, true);
  } finally {
    await c.query('ROLLBACK');
    await c.query(up);
    c.release();
    await f.close();
  }
});

test('0088 and holds: a live staffed reservation on a different calendar blocks the full series; release restores it', { skip: !enabled }, async () => {
  const f = await serviceSetup();
  try {
    const cal = await serviceCalendar(f.service), other = await serviceCalendar(f.service);
    const time = { starts_at: '2027-04-05T23:00:00Z', ends_at: '2027-04-06T01:00:00Z' };
    const hold = await f.service.holdSlot(A, { calendar_id: other.id, staff_user_id: STAFF, ...time });
    const input = seriesBody(cal.id, { staff_user_id: STAFF });
    await assert.rejects(f.service.bookSeries(A,input), e=>e.status===409 && /visit 3\b/.test(e.message));
    await rejectsStatus(f.service.bookSeries(A,{...input,hold_id:hold.id}),422);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE series_id IS NOT NULL')).rows[0].n,0);
    assert.equal(await f.service.releaseHold(A,hold.id),true);
    assert.equal((await f.service.bookSeries(A,input)).appointments.length,4);
    await rejectsStatus(f.service.holdSlot(A,{calendar_id:other.id,staff_user_id:STAFF,...time}),409);
  } finally { await f.close(); }
});

test('0088 and holds: series and later-slot reservation racing on distinct calendars for one staff member cannot both land', { skip: !enabled }, async () => {
  for (let round=0;round<3;round+=1) {
    const f=await serviceSetup();
    try {
      const cal=await serviceCalendar(f.service),other=await serviceCalendar(f.service);
      const results=await Promise.allSettled([
        f.service.bookSeries(A,seriesBody(cal.id,{staff_user_id:STAFF})),
        f.service.holdSlot(A,{calendar_id:other.id,staff_user_id:STAFF,starts_at:'2027-04-05T23:00:00Z',ends_at:'2027-04-06T01:00:00Z'}),
      ]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
      const n=(await f.pool.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE series_id IS NOT NULL')).rows[0].n;
      const holds=(await f.pool.query('SELECT count(*)::int AS n FROM chatbot_booking_holds WHERE released_at IS NULL')).rows[0].n;
      assert.deepEqual([n,holds],results[0].status==='fulfilled'?[4,0]:[0,1]);
    } finally { await f.close(); }
  }
});
