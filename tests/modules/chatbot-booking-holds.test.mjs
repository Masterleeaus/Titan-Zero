// Holding a time while a customer finishes booking (#630, Scheduled hold(); table chatbot_booking_holds from 0052).
// Run: node --test --experimental-transform-types tests/modules/chatbot-booking-holds.test.mjs
// No database, no network. Storage is the in-memory implementation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookingService, createMemoryBookingStorage } from '../../server/modules/chatbot/bookings/index.ts';
import { validateHoldInput } from '../../server/modules/chatbot/bookings/validation.ts';

const CO_A = '11111111-1111-4111-8111-111111111111';
const CO_B = '22222222-2222-4222-8222-222222222222';
const START = new Date('2026-12-14T00:00:00Z');
const MEL = 'Australia/Melbourne';
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const EVERY_DAY = Object.fromEntries(DAYS.map((d) => [d, { enabled: true, start: '00:00', end: '23:59' }]));
const T = '2026-12-15T01:00:00.000Z';
const T_END = '2026-12-15T02:00:00.000Z';

function harness() {
  let clock = START.getTime();
  const storage = createMemoryBookingStorage({ staff: [{ companyId: CO_A, userId: 'user-ana' }], now: () => new Date(clock) });
  const service = createBookingService({ storage, now: () => new Date(clock), enabled: true, bridgeEvent: () => {} });
  return { storage, service, advance: (ms) => { clock += ms; } };
}
const calendar = (h, extra = {}) => h.service.createCalendar(CO_A, { name: 'Crew', timezone: MEL, availability: EVERY_DAY, buffer_minutes: 0, ...extra });
const booking = (calendarId, extra = {}) => ({
  calendar_id: calendarId, customer_name: 'Sam', customer_email: 'sam@example.com', starts_at: T, ends_at: T_END, ...extra,
});
const hold = (calendarId, extra = {}) => ({ calendar_id: calendarId, starts_at: T, ends_at: T_END, ...extra });
async function rejectsStatus(promise, status, pattern) {
  await assert.rejects(promise, (e) => e.status === status && (!pattern || pattern.test(e.message)), `expected ${status}`);
}

test('a hold lasts 10 minutes unless asked, and only 60 to 1800 seconds', () => {
  assert.equal(validateHoldInput(hold('c')).ttlSeconds, 600);
  assert.equal(validateHoldInput(hold('c', { ttl_seconds: 60 })).ttlSeconds, 60);
  for (const bad of [59, 1801, 1.5]) assert.throws(() => validateHoldInput(hold('c', { ttl_seconds: bad })), /ttl_seconds/);
  assert.throws(() => validateHoldInput(hold('c', { price: 1 })), /unknown field "price"/);
});

test('a live hold blocks the time for others, in free times and when booking', async () => {
  const h = harness();
  const cal = await calendar(h);
  const held = await h.service.holdSlot(CO_A, hold(cal.id));
  assert.equal(held.expiresAt.toISOString(), new Date(START.getTime() + 600_000).toISOString());
  const free = await h.service.getAvailability(CO_A, cal.id, { from: '2026-12-14T13:00:00Z', to: '2026-12-15T13:00:00Z', duration_minutes: 60 });
  assert.ok(!free.slots.some((s) => s.start === T), 'held time is not offered');
  assert.ok(free.busy.some((b) => b.start === T), 'held time shows as busy');
  await rejectsStatus(h.service.book(CO_A, booking(cal.id)), 409, /no longer available/);
  await rejectsStatus(h.service.holdSlot(CO_A, hold(cal.id)), 409, /no longer available/);
});

test('booking with the hold takes the time and releases the hold; the hold cannot be used twice', async () => {
  const h = harness();
  const cal = await calendar(h);
  const held = await h.service.holdSlot(CO_A, hold(cal.id));
  const booked = await h.service.book(CO_A, booking(cal.id, { hold_id: held.id }));
  assert.equal(booked.status, 'confirmed');
  assert.ok((await h.storage.findHold(CO_A, held.id)).releasedAt, 'the hold is released by the booking');
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, { hold_id: held.id, customer_name: 'Pat' })), 409, /hold has ended/);
});

test('a hold must match the booking exactly', async () => {
  const h = harness();
  const cal = await calendar(h);
  const held = await h.service.holdSlot(CO_A, hold(cal.id));
  const later = { starts_at: '2026-12-15T03:00:00.000Z', ends_at: '2026-12-15T04:00:00.000Z' };
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, { hold_id: held.id, ...later })), 409, /hold has ended or is for another time/);
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, { hold_id: held.id, staff_user_id: 'user-ana' })), 409, /another time/);
  await rejectsStatus(h.service.waitlist(CO_A, booking(cal.id, { hold_id: held.id })), 422, /hold_id/);
});

test('an expired or released hold stops blocking the time', async () => {
  const h = harness();
  const cal = await calendar(h);
  const held = await h.service.holdSlot(CO_A, hold(cal.id, { ttl_seconds: 60 }));
  h.advance(61_000);
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, { hold_id: held.id })), 409, /hold has ended/);
  const someone = await h.service.book(CO_A, booking(cal.id, { customer_name: 'Pat' }));
  assert.equal(someone.status, 'confirmed');

  const cal2 = await calendar(h, { name: 'Second' });
  const held2 = await h.service.holdSlot(CO_A, hold(cal2.id));
  assert.equal(await h.service.releaseHold(CO_A, held2.id), true);
  assert.equal(await h.service.releaseHold(CO_A, held2.id), false, 'releasing twice changes nothing');
  assert.equal((await h.service.book(CO_A, booking(cal2.id))).status, 'confirmed');
});

test('a hold for a staff member blocks them on other calendars too', async () => {
  const h = harness();
  const a = await calendar(h);
  const b = await calendar(h, { name: 'Other' });
  await h.service.holdSlot(CO_A, hold(a.id, { staff_user_id: 'user-ana' }));
  await rejectsStatus(h.service.book(CO_A, booking(b.id, { staff_user_id: 'user-ana' })), 409);
  assert.equal((await h.service.book(CO_A, booking(b.id))).status, 'confirmed', 'without that staff member the other calendar is free');
});

test('holds follow the same rules as bookings: past, notice, hours, company', async () => {
  const h = harness();
  const cal = await calendar(h, { min_notice_minutes: 2 * 24 * 60 });
  await rejectsStatus(h.service.holdSlot(CO_A, hold(cal.id)), 422, /notice/);
  await rejectsStatus(h.service.holdSlot(CO_A, hold(cal.id, { starts_at: '2026-12-13T01:00:00Z', ends_at: '2026-12-13T02:00:00Z' })), 422, /past/);
  await rejectsStatus(h.service.holdSlot(CO_B, hold(cal.id)), 404);
  const other = await calendar(h, { name: 'Hours', availability: { tuesday: { enabled: true, start: '13:00', end: '17:00' } } });
  await rejectsStatus(h.service.holdSlot(CO_A, hold(other.id)), 422, /working hours/);
  assert.equal(await h.service.releaseHold(CO_B, (await h.service.holdSlot(CO_A, hold((await calendar(h, { name: 'Free' })).id))).id), false);
});

test('a calendar change after service precheck refuses a new hold without writing one', async () => {
  const h = harness(), cal = await calendar(h);
  const insert = h.storage.insertHold;
  h.storage.insertHold = async (...args) => {
    await h.service.updateCalendar(CO_A, cal.id, { name: 'Crew', timezone: MEL, availability: {}, buffer_minutes: 0, expected_version: cal.version });
    return insert(...args);
  };
  await rejectsStatus(h.service.holdSlot(CO_A, hold(cal.id)), 409);
  assert.equal((await h.storage.listLiveHolds(CO_A, cal.id, null, { from: new Date(T), to: new Date(T_END) }, START)).length, 0);
});

test('held conversion rechecks staff hours and keeps the original hold unconsumed', async () => {
  const h = harness(), cal = await calendar(h);
  const held = await h.service.holdSlot(CO_A, hold(cal.id, { staff_user_id: 'user-ana' }));
  const insert = h.storage.insertAppointment;
  h.storage.insertAppointment = async (...args) => {
    await h.service.setStaffHours(CO_A, 'user-ana', { timezone: MEL, availability: { tuesday: { enabled: true, start: '13:00', end: '17:00' } } });
    return insert(...args);
  };
  const req = booking(cal.id, { hold_id: held.id, staff_user_id: 'user-ana' });
  await rejectsStatus(h.service.book(CO_A, req), 409);
  assert.equal((await h.storage.findHold(CO_A, held.id)).releasedAt, null);
  h.storage.insertAppointment = insert;
  await h.service.clearStaffHours(CO_A, 'user-ana');
  const key = { idempotencyKey: 'hold-confirm-once', actor: 'user:owner' };
  const result = await h.service.book(CO_A, req, key);
  h.advance(2 * 24 * 3600_000);
  assert.equal((await h.service.book(CO_A, req, key)).id, result.id, 'completed retry bypasses changed eligibility');
});

test('clock advancing during a hold or confirmation does not bypass minimum notice', async () => {
  const h = harness(), cal = await calendar(h, { min_notice_minutes: 60 });
  const start = new Date(START.getTime() + 61 * 60_000).toISOString();
  const end = new Date(START.getTime() + 121 * 60_000).toISOString();
  const insert = h.storage.insertHold;
  h.storage.insertHold = async (...args) => { h.advance(2 * 60_000); return insert(...args); };
  await rejectsStatus(h.service.holdSlot(CO_A, hold(cal.id, { starts_at: start, ends_at: end })), 409);
  h.storage.insertHold = insert;
  const secondStart = new Date(START.getTime() + 63 * 60_000).toISOString();
  const secondEnd = new Date(START.getTime() + 123 * 60_000).toISOString();
  const held = await h.service.holdSlot(CO_A, hold(cal.id, { starts_at: secondStart, ends_at: secondEnd }));
  const confirm = h.storage.insertAppointment;
  h.storage.insertAppointment = async (...args) => { h.advance(2 * 60_000); return confirm(...args); };
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, { starts_at: secondStart, ends_at: secondEnd, hold_id: held.id })), 409);
  assert.equal((await h.storage.findHold(CO_A, held.id)).releasedAt, null);
});

test('a hold blocks moving another booking into it', async () => {
  const h = harness();
  const cal = await calendar(h);
  const early = await h.service.book(CO_A, booking(cal.id, { starts_at: '2026-12-14T23:00:00.000Z', ends_at: '2026-12-15T00:00:00.000Z' }));
  await h.service.holdSlot(CO_A, hold(cal.id));
  await rejectsStatus(h.service.reschedule(CO_A, early.id, { starts_at: T, ends_at: T_END }, { expectedVersion: early.version }), 409);
});
