// Minimum booking notice and owner edits of booking calendar settings (#630, Scheduled donor min_notice; migration
// 0083). Run: node --test --experimental-transform-types tests/modules/chatbot-booking-calendar-settings.test.mjs
// No database, no network. Storage is the in-memory implementation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookingService, createMemoryBookingStorage } from '../../server/modules/chatbot/bookings/index.ts';
import { validateCalendarInput, validateCalendarUpdate, MAX_MIN_NOTICE_MINUTES } from '../../server/modules/chatbot/bookings/validation.ts';

const CO_A = '11111111-1111-4111-8111-111111111111';
const CO_B = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-14T00:00:00Z');
const MEL = 'Australia/Melbourne';
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const EVERY_DAY = Object.fromEntries(DAYS.map((d) => [d, { enabled: true, start: '00:00', end: '23:59' }]));
const HOUR = 3_600_000;
const iso = (ms) => new Date(NOW.getTime() + ms).toISOString();

function harness() {
  const storage = createMemoryBookingStorage({ staff: [] });
  const service = createBookingService({ storage, now: () => NOW, enabled: true });
  return { storage, service };
}
const calendarBody = (extra = {}) => ({ name: 'Crew', timezone: MEL, availability: EVERY_DAY, buffer_minutes: 0, ...extra });
const booking = (calendarId, startMs, minutes = 60) => ({
  calendar_id: calendarId, customer_name: 'Sam', customer_email: 'sam@example.com',
  starts_at: iso(startMs), ends_at: iso(startMs + minutes * 60_000),
});
async function rejectsStatus(promise, status, pattern) {
  await assert.rejects(promise, (e) => e.status === status && (!pattern || pattern.test(e.message)), `expected ${status}`);
}

test('notice defaults to 0, accepts up to 30 days and refuses anything else', () => {
  assert.equal(validateCalendarInput(calendarBody()).minNoticeMinutes, 0);
  assert.equal(validateCalendarInput(calendarBody({ min_notice_minutes: 120 })).minNoticeMinutes, 120);
  assert.equal(MAX_MIN_NOTICE_MINUTES, 43200);
  for (const bad of [-1, 43201, 1.5, '60']) {
    assert.throws(() => validateCalendarInput(calendarBody({ min_notice_minutes: bad })), /min_notice_minutes/);
  }
});

test('an edit must carry the version it was made from', () => {
  assert.throws(() => validateCalendarUpdate(calendarBody()), /expected_version/);
  assert.throws(() => validateCalendarUpdate(calendarBody({ expected_version: 0 })), /expected_version/);
  const ok = validateCalendarUpdate(calendarBody({ expected_version: 3, min_notice_minutes: 60 }));
  assert.equal(ok.expectedVersion, 3);
  assert.equal(ok.calendar.minNoticeMinutes, 60);
});

test('free times and bookings respect the notice; 0 notice keeps today\'s behaviour', async () => {
  const h = harness();
  const none = await h.service.createCalendar(CO_A, calendarBody());
  const early = await h.service.book(CO_A, booking(none.id, 1 * HOUR));
  assert.equal(early.status, 'confirmed');

  const cal = await h.service.createCalendar(CO_A, calendarBody({ min_notice_minutes: 24 * 60 }));
  assert.equal(cal.minNoticeMinutes, 1440);
  const free = await h.service.getAvailability(CO_A, cal.id, { from: iso(0), to: iso(48 * HOUR), duration_minutes: 60 });
  assert.ok(free.slots.length > 0);
  assert.ok(free.slots.every((s) => Date.parse(s.start) >= NOW.getTime() + 24 * HOUR), 'no slot inside the notice');
  await rejectsStatus(h.service.book(CO_A, booking(cal.id, 2 * HOUR)), 422, /at least 1 day notice/);
  await rejectsStatus(h.service.waitlist(CO_A, booking(cal.id, 2 * HOUR)), 422, /notice/);
  const ok = await h.service.book(CO_A, booking(cal.id, 25 * HOUR));
  assert.equal(ok.status, 'confirmed');
  // Moving it inside the notice is refused; moving it later is fine.
  await rejectsStatus(
    h.service.reschedule(CO_A, ok.id, { starts_at: iso(3 * HOUR), ends_at: iso(4 * HOUR) }, { expectedVersion: ok.version }),
    422,
    /notice/,
  );
  const moved = await h.service.reschedule(CO_A, ok.id, { starts_at: iso(30 * HOUR), ends_at: iso(31 * HOUR) }, { expectedVersion: ok.version });
  assert.equal(moved.version, ok.version + 1);
});

test('the notice reads as a person would say it', async () => {
  const h = harness();
  for (const [minutes, words] of [[90, '90 minutes'], [120, '2 hours'], [60, '1 hour'], [2880, '2 days']]) {
    const cal = await h.service.createCalendar(CO_A, calendarBody({ min_notice_minutes: minutes }));
    await rejectsStatus(h.service.book(CO_A, booking(cal.id, 5 * 60_000)), 422, new RegExp(`at least ${words} notice`));
  }
});

test('an owner edit replaces the settings and bumps the version; a stale or other-company edit is refused', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, calendarBody());
  assert.equal(cal.version, 1);
  const lunch = { ...EVERY_DAY, tuesday: { enabled: true, start: '09:00', end: '17:00' } };
  const updated = await h.service.updateCalendar(CO_A, cal.id, calendarBody({
    name: 'Domestic crew', availability: lunch, buffer_minutes: 15, min_notice_minutes: 120, expected_version: 1,
  }));
  assert.equal(updated.version, 2);
  assert.equal(updated.name, 'Domestic crew');
  assert.equal(updated.bufferMinutes, 15);
  assert.equal(updated.minNoticeMinutes, 120);
  assert.deepEqual(updated.availability.tuesday, { enabled: true, start: '09:00', end: '17:00' });
  await rejectsStatus(h.service.updateCalendar(CO_A, cal.id, calendarBody({ expected_version: 1 })), 409, /reload/);
  await rejectsStatus(h.service.updateCalendar(CO_B, cal.id, calendarBody({ expected_version: 2 })), 404);
  await rejectsStatus(h.service.updateCalendar(CO_A, 'no-such-calendar', calendarBody({ expected_version: 1 })), 404);
});

test('an edit never moves or cancels existing bookings', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, calendarBody());
  const booked = await h.service.book(CO_A, booking(cal.id, 2 * HOUR));
  await h.service.updateCalendar(CO_A, cal.id, calendarBody({ min_notice_minutes: 1440, expected_version: 1 }));
  const rows = await h.service.listAppointments(CO_A, cal.id, { from: iso(0), to: iso(48 * HOUR) });
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.startsAt.toISOString()]), [[booked.id, 'confirmed', booked.startsAt.toISOString()]]);
});

test('a start-time interval lets a long clean start every 30 minutes; none keeps back-to-back starts', async () => {
  const h = harness();
  const hours = { tuesday: { enabled: true, start: '09:00', end: '17:00' } };
  // Tuesday 2026-12-15, Melbourne, UTC+11: 09:00 local is 2026-12-14T22:00Z.
  const day = { from: '2026-12-14T13:00:00.000Z', to: '2026-12-15T13:00:00.000Z', duration_minutes: 180 };
  const plain = await h.service.createCalendar(CO_A, calendarBody({ availability: hours }));
  assert.equal(plain.slotIntervalMinutes, null);
  const back = await h.service.getAvailability(CO_A, plain.id, day);
  assert.deepEqual(back.slots.map((s) => s.start), ['2026-12-14T22:00:00.000Z', '2026-12-15T01:00:00.000Z']);
  const stepped = await h.service.createCalendar(CO_A, calendarBody({ availability: hours, slot_interval_minutes: 30 }));
  assert.equal(stepped.slotIntervalMinutes, 30);
  const free = await h.service.getAvailability(CO_A, stepped.id, day);
  assert.equal(free.slots.length, 11, '09:00 to 14:00 every 30 minutes');
  assert.equal(free.slots[1].start, '2026-12-14T22:30:00.000Z');
  assert.equal(free.slots.at(-1).end, '2026-12-15T06:00:00.000Z');
  // A booking still blocks every start that would overlap it.
  await h.service.book(CO_A, booking(stepped.id, Date.parse('2026-12-15T01:00:00Z') - NOW.getTime(), 60));
  const after = await h.service.getAvailability(CO_A, stepped.id, day);
  assert.ok(after.slots.every((s) => Date.parse(s.end) <= Date.parse('2026-12-15T01:00:00Z') || Date.parse(s.start) >= Date.parse('2026-12-15T02:00:00Z')));
});

test('the interval must be 5 to 240 whole minutes, or left out', () => {
  assert.equal(validateCalendarInput(calendarBody()).slotIntervalMinutes, null);
  assert.equal(validateCalendarInput(calendarBody({ slot_interval_minutes: null })).slotIntervalMinutes, null);
  assert.equal(validateCalendarInput(calendarBody({ slot_interval_minutes: 15 })).slotIntervalMinutes, 15);
  for (const bad of [0, 4, 241, 7.5, '30']) {
    assert.throws(() => validateCalendarInput(calendarBody({ slot_interval_minutes: bad })), /slot_interval_minutes/);
  }
});
