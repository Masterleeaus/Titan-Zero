// Daily breaks inside weekly hours (#630, Scheduled BreakWindow). A break, such as lunch, is not bookable.
// Run: node --test --experimental-transform-types tests/modules/chatbot-booking-breaks.test.mjs
// No database, no network. Storage is the in-memory implementation, seeded with staff.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookingService, createMemoryBookingStorage } from '../../server/modules/chatbot/bookings/index.ts';
import { workingWindows } from '../../server/modules/chatbot/bookings/availability.ts';
import { validateCalendarInput, validateStaffHoursInput, MAX_BREAKS_PER_DAY } from '../../server/modules/chatbot/bookings/validation.ts';

const CO_A = '11111111-1111-4111-8111-111111111111';
// Melbourne is UTC+11 in December. 2026-12-15 is a Tuesday. 09:00 Melbourne = 22:00Z the day before.
const NOW = new Date('2026-12-14T00:00:00Z');
const MEL = 'Australia/Melbourne';
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const EVERY_DAY = Object.fromEntries(DAYS.map((d) => [d, { enabled: true, start: '00:00', end: '23:59' }]));
const LUNCH = [{ start: '12:00', end: '13:00' }];
const DAY = { from: '2026-12-14T13:00:00.000Z', to: '2026-12-15T13:00:00.000Z' }; // all of Tuesday, Melbourne
const at = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, 14, 13 + h, m)).toISOString(); // Tuesday hh:mm Melbourne
};

function harness() {
  const storage = createMemoryBookingStorage({ staff: [{ companyId: CO_A, userId: 'user-ana' }] });
  const service = createBookingService({ storage, now: () => NOW, enabled: true });
  return { storage, service };
}

function body(calendarId, startsIso, minutes = 60, extra = {}) {
  const starts = new Date(startsIso);
  return {
    calendar_id: calendarId,
    customer_name: 'Sam Customer',
    customer_email: 'sam@example.com',
    starts_at: starts.toISOString(),
    ends_at: new Date(starts.getTime() + minutes * 60_000).toISOString(),
    ...extra,
  };
}

const issuesOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.issues ?? [e.message];
  }
  return [];
};
const hours = (tuesday) => ({ timezone: MEL, availability: { tuesday } });

/* ---------- validation ---------- */

test('breaks are optional, sorted by start and kept on the day', () => {
  const plain = validateStaffHoursInput(hours({ enabled: true, start: '09:00', end: '17:00' }));
  assert.equal(plain.availability.tuesday.breaks, undefined, 'no breaks key when none were sent');
  const out = validateStaffHoursInput(
    hours({ enabled: true, start: '08:00', end: '17:00', breaks: [{ start: '15:00', end: '15:15' }, { start: '12:00', end: '12:30' }] }),
  );
  assert.deepEqual(out.availability.tuesday.breaks, [
    { start: '12:00', end: '12:30' },
    { start: '15:00', end: '15:15' },
  ]);
  const cal = validateCalendarInput({ name: 'Crew', timezone: MEL, availability: { tuesday: { enabled: true, start: '09:00', end: '17:00', breaks: LUNCH } } });
  assert.deepEqual(cal.availability.tuesday.breaks, LUNCH, 'calendars take breaks too');
});

test('bad breaks are refused with a clear reason', () => {
  const day = (breaks) => issuesOf(() => validateStaffHoursInput(hours({ enabled: true, start: '09:00', end: '17:00', breaks })));
  assert.match(day('12:00').join(), /breaks must be a list/);
  assert.match(day([{ start: '12', end: '13:00' }]).join(), /must be HH:MM/);
  assert.match(day([{ start: '13:00', end: '12:00' }]).join(), /end must be after start/);
  assert.match(day([{ start: '08:30', end: '09:30' }]).join(), /inside the day's hours/);
  assert.match(day([{ start: '16:30', end: '17:30' }]).join(), /inside the day's hours/);
  assert.match(day([{ start: '12:00', end: '13:00' }, { start: '12:30', end: '13:30' }]).join(), /must not overlap/);
  assert.match(day([{ start: '12:00', end: '13:00', note: 'x' }]).join(), /unknown field "note"/);
  const many = Array.from({ length: MAX_BREAKS_PER_DAY + 1 }, (_, i) => ({ start: `1${i}:00`, end: `1${i}:10` }));
  assert.match(day(many).join(), /at most 4 breaks/);
});

test('on a day that is off, breaks are kept but not checked against the hours', () => {
  const out = validateStaffHoursInput(hours({ enabled: false, start: '09:00', end: '17:00', breaks: [{ start: '18:00', end: '19:00' }] }));
  assert.deepEqual(out.availability.tuesday.breaks, [{ start: '18:00', end: '19:00' }]);
});

/* ---------- windows ---------- */

test('a break splits the day into two windows', () => {
  const windows = workingWindows(
    { timezone: MEL, availability: { tuesday: { enabled: true, start: '09:00', end: '17:00', breaks: LUNCH } } },
    new Date(DAY.from),
    new Date(DAY.to),
  );
  assert.deepEqual(
    windows.map((w) => [w.start.toISOString(), w.end.toISOString()]),
    [
      [at('09:00'), at('12:00')],
      [at('13:00'), at('17:00')],
    ],
  );
});

test('breaks at the start or end of the day trim it, and back-to-back breaks act as one', () => {
  const windows = workingWindows(
    {
      timezone: MEL,
      availability: {
        tuesday: {
          enabled: true,
          start: '09:00',
          end: '17:00',
          breaks: [{ start: '09:00', end: '09:30' }, { start: '12:00', end: '12:30' }, { start: '12:30', end: '13:00' }, { start: '16:30', end: '17:00' }],
        },
      },
    },
    new Date(DAY.from),
    new Date(DAY.to),
  );
  assert.deepEqual(
    windows.map((w) => [w.start.toISOString(), w.end.toISOString()]),
    [
      [at('09:30'), at('12:00')],
      [at('13:00'), at('16:30')],
    ],
  );
});

/* ---------- service ---------- */

test('free times leave out a staff member\'s lunch break', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, { name: 'Crew', timezone: MEL, availability: EVERY_DAY, buffer_minutes: 0 });
  await h.service.setStaffHours(CO_A, 'user-ana', hours({ enabled: true, start: '09:00', end: '17:00', breaks: LUNCH }));
  const free = await h.service.getAvailability(CO_A, cal.id, { ...DAY, duration_minutes: 60, staff_user_id: 'user-ana' });
  const starts = free.slots.map((s) => new Date(s.start).toISOString());
  assert.deepEqual(starts, ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00'].map(at));
});

test('a booking cannot start in, or run across, a break; one that ends as the break starts is fine', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, { name: 'Crew', timezone: MEL, availability: EVERY_DAY, buffer_minutes: 0 });
  await h.service.setStaffHours(CO_A, 'user-ana', hours({ enabled: true, start: '09:00', end: '17:00', breaks: LUNCH }));
  const ana = { staff_user_id: 'user-ana' };
  await assert.rejects(h.service.book(CO_A, body(cal.id, at('12:15'), 30, ana)), (e) => e.status === 422 && /working hours/.test(e.message));
  await assert.rejects(h.service.book(CO_A, body(cal.id, at('11:30'), 60, ana)), (e) => e.status === 422 && /working hours/.test(e.message));
  const ok = await h.service.book(CO_A, body(cal.id, at('11:00'), 60, ana));
  assert.equal(ok.status, 'confirmed');
  const after = await h.service.book(CO_A, body(cal.id, at('13:00'), 60, ana));
  assert.equal(after.status, 'confirmed');
});

test('moving a booking into a break is refused', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, { name: 'Crew', timezone: MEL, availability: EVERY_DAY, buffer_minutes: 0 });
  await h.service.setStaffHours(CO_A, 'user-ana', hours({ enabled: true, start: '09:00', end: '17:00', breaks: LUNCH }));
  const booked = await h.service.book(CO_A, body(cal.id, at('10:00'), 60, { staff_user_id: 'user-ana' }));
  await assert.rejects(
    h.service.reschedule(CO_A, booked.id, { starts_at: at('12:00'), ends_at: at('13:00') }, { expectedVersion: booked.version }),
    (e) => e.status === 422 && /working hours/.test(e.message),
  );
});

test('a calendar break applies to everyone booked on that calendar', async () => {
  const h = harness();
  const cal = await h.service.createCalendar(CO_A, {
    name: 'Crew',
    timezone: MEL,
    availability: { tuesday: { enabled: true, start: '09:00', end: '17:00', breaks: LUNCH } },
    buffer_minutes: 0,
  });
  const free = await h.service.getAvailability(CO_A, cal.id, { ...DAY, duration_minutes: 60 });
  assert.ok(!free.slots.some((s) => new Date(s.start).toISOString() === at('12:00')));
  await assert.rejects(h.service.book(CO_A, body(cal.id, at('12:00'), 60)), (e) => e.status === 422 && /working hours/.test(e.message));
});
