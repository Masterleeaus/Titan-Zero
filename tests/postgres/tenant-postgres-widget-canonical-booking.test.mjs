// #196: voice chat widget bookings go through the canonical booking service, on the restricted role, so they show
// in the business's calendar. Disposable PostgreSQL only.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { prepareTenantPostgres } from '../../scripts/tenant-postgres-prepare.mjs';
import { createScratchDatabase, enabled } from './support/tenancy-migration-chain.mjs';
import { createBookingService } from '../../server/modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { bookWidgetAppointment } from '../../server/modules/widget/widget-canonical-booking.ts';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';

test('widget booking writes one canonical appointment, replays safely and refuses without writing', { skip: !enabled, timeout: 60000 }, async () => {
  const scratch = await createScratchDatabase();
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  try {
    await prepareTenantPostgres(scratch.url);
    await pool.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B'),($3,'C')", [A, B, C]);
    const now = new Date('2027-02-01T00:00:00Z');
    const owner = createBookingService({ storage: createDrizzleBookingStorage({ db: drizzle(pool) }), enabled: true, now: () => now });
    const hours = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [d, { enabled: true, start: '09:00', end: '17:00' }]));
    const calA = (await owner.createCalendar(A, { name: 'Desk', timezone: 'Australia/Melbourne', availability: hours, buffer_minutes: 0 })).id;
    await owner.createCalendar(B, { name: 'One', timezone: 'UTC', availability: hours, buffer_minutes: 0 });
    await owner.createCalendar(B, { name: 'Two', timezone: 'UTC', availability: hours, buffer_minutes: 0 });
    const bridge = [], leads = [];
    const deps = {
      db: drizzle(pool), env: { CHATBOT_BOOKINGS_ENABLED: 'true' }, now: () => now,
      bridgeEvent: (...args) => { bridge.push(args); },
      lead: async (...args) => { leads.push(args); return { status: 'saved' }; },
    };
    const request = { companyId: A, widgetId: 'widget-1', widgetName: 'Site', sessionId: 'session-1', customerName: 'Alex Caller', customerPhone: '+61400000001', customerEmail: null, date: '2027-02-02', time: '10:00', notes: 'Back door' };
    const count = async (co) => (await pool.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1', [co])).rows[0].n;

    const first = await bookWidgetAppointment(deps, request);
    assert.equal(first.ok, true, JSON.stringify(first));
    // 10:00 in Melbourne in February (UTC+11) is 23:00 UTC the day before, on the company's own calendar.
    assert.equal(first.startsAt.toISOString(), '2027-02-01T23:00:00.000Z');
    const row = (await pool.query('SELECT company_id::text, calendar_id::text, status, customer_name, customer_phone, ends_at FROM chatbot_appointments WHERE id=$1', [first.appointmentId])).rows[0];
    assert.deepEqual({ ...row, ends_at: row.ends_at.toISOString() }, { company_id: A, calendar_id: calA, status: 'confirmed', customer_name: 'Alex Caller', customer_phone: '+61400000001', ends_at: '2027-02-01T23:30:00.000Z' });
    assert.equal(bridge.length, 1);
    assert.equal(bridge[0][0], A); assert.equal(bridge[0][1], 'booking.created'); assert.equal(bridge[0][2].bookingId, first.appointmentId);
    assert.equal(leads.length, 1); assert.equal(leads[0][2].sourceRef, first.appointmentId);

    // A voice agent retrying the same booking gets the same appointment and raises nothing again.
    const retry = await bookWidgetAppointment(deps, request);
    assert.equal(retry.ok, true); assert.equal(retry.appointmentId, first.appointmentId); assert.equal(retry.replayed, true);
    assert.equal(await count(A), 1); assert.equal(bridge.length, 1); assert.equal(leads.length, 1);

    // Another caller asking for the taken time, a time outside working hours or a past time is refused with nothing written.
    const taken = await bookWidgetAppointment(deps, { ...request, sessionId: 'session-2', customerPhone: '+61400000002' });
    assert.deepEqual(taken, { ok: false, status: 409, message: 'That time is no longer available. No appointment was made.' });
    const late = await bookWidgetAppointment(deps, { ...request, sessionId: 'session-3', time: '20:00' });
    assert.equal(late.ok, false); assert.equal(late.status, 422); assert.match(late.message, /outside working hours/);
    const past = await bookWidgetAppointment(deps, { ...request, sessionId: 'session-4', date: '2027-01-30' });
    assert.equal(past.ok, false); assert.equal(past.status, 400);
    const badTime = await bookWidgetAppointment(deps, { ...request, sessionId: 'session-5', time: '10am' });
    assert.equal(badTime.ok, false); assert.equal(badTime.status, 400);
    assert.equal(await count(A), 1);

    // Several calendars, no calendar, or bookings switched off: nothing is guessed and nothing is written.
    for (const [co, env] of [[B, deps.env], [C, deps.env], [A, {}]]) {
      const refused = await bookWidgetAppointment({ ...deps, env }, { ...request, companyId: co, sessionId: 'other-' + co, time: '11:00' });
      assert.equal(refused.ok, false); assert.equal(refused.status, 503); assert.match(refused.message, /no appointment was made/);
    }
    assert.equal(await count(B), 0); assert.equal(await count(C), 0); assert.equal(await count(A), 1);
    assert.equal(bridge.length, 1); assert.equal(leads.length, 1);

    // The booking is the company's own: another tenant cannot see it under row-level security.
    const seen = (co) => withTenant(pool, co, async (db) => (await db.query('SELECT id FROM chatbot_appointments WHERE id=$1', [first.appointmentId])).rows.length);
    assert.equal(await seen(A), 1); assert.equal(await seen(B), 0);
    await assert.rejects(bookWidgetAppointment(deps, { ...request, companyId: 'not-a-company' }));
  } finally {
    await pool.end();
    await scratch.drop();
  }
});
