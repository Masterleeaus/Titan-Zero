// Repeating cleans (#706, booking side): a weekly, fortnightly or four-weekly series of ordinary bookings.
// Run: node --test --experimental-transform-types tests/modules/chatbot-booking-series.test.mjs
// No database, no network. Storage is the in-memory implementation, seeded with staff.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookingService, createMemoryBookingStorage } from '../../server/modules/chatbot/bookings/index.ts';
import { seriesVisitTimes } from '../../server/modules/chatbot/bookings/series.ts';
import { validateSeriesInput, MAX_SERIES_VISITS } from '../../server/modules/chatbot/bookings/validation.ts';

const CO_A = '11111111-1111-4111-8111-111111111111';
const CO_B = '22222222-2222-4222-8222-222222222222';
const MEL = 'Australia/Melbourne';
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const EVERY_DAY = Object.fromEntries(DAYS.map((d) => [d, { enabled: true, start: '00:00', end: '23:59' }]));
// Melbourne daylight saving ends on Sunday 2027-04-04 (UTC+11 to UTC+10) and starts on Sunday 2026-10-04.
// Tuesday 2027-03-23 09:00 Melbourne is 2027-03-22T22:00Z.
const FIRST = '2027-03-22T22:00:00.000Z';

function harness(now = new Date('2026-12-14T00:00:00Z')) {
  const storage = createMemoryBookingStorage({ staff: [{ companyId: CO_A, userId: 'user-ana' }] });
  const service = createBookingService({ storage, now: () => now, enabled: true });
  return { storage, service };
}

async function calendar(service, extra = {}) {
  return service.createCalendar(CO_A, { name: 'Cleans', timezone: MEL, availability: EVERY_DAY, ...extra });
}

function body(calendarId, startsIso, extra = {}) {
  const starts = new Date(startsIso);
  return {
    calendar_id: calendarId,
    customer_name: 'Sam Customer',
    customer_email: 'sam@example.com',
    starts_at: starts.toISOString(),
    ends_at: new Date(starts.getTime() + 120 * 60_000).toISOString(),
    repeat_every: 'week',
    repeat_count: 4,
    ...extra,
  };
}

async function rejects(promise) {
  try {
    await promise;
  } catch (e) {
    return { status: e.status, issues: e.issues ?? [e.message] };
  }
  assert.fail('expected the call to be refused');
}

/* ---------- validation and visit times ---------- */

test('repeat_every and repeat_count are checked, and the series stays within 364 days', () => {
  const base = body('cal', FIRST);
  assert.equal(validateSeriesInput(base).count, 4);
  for (const bad of [{ repeat_every: 'daily' }, { repeat_count: 1 }, { repeat_count: MAX_SERIES_VISITS + 1 }, { repeat_count: 2.5 }]) {
    assert.throws(() => validateSeriesInput({ ...base, ...bad }), (e) => e.status === 422);
  }
  assert.equal(validateSeriesInput({ ...base, repeat_every: 'four_weeks', repeat_count: 14 }).count, 14, '13 x 28 = 364 days');
  assert.throws(() => validateSeriesInput({ ...base, repeat_every: 'four_weeks', repeat_count: 15 }), /within 364 days/);
  assert.throws(() => validateSeriesInput({ ...base, surprise: true }), (e) => e.status === 422, 'unknown keys still refused');
});

test('visits keep the local time across a daylight-saving change', () => {
  const start = new Date(FIRST);
  const times = seriesVisitTimes(start, new Date(start.getTime() + 3_600_000), MEL, 7, 4);
  assert.deepEqual(
    times.map((t) => t.ok && t.startsAt.toISOString()),
    ['2027-03-22T22:00:00.000Z', '2027-03-29T22:00:00.000Z', '2027-04-05T23:00:00.000Z', '2027-04-12T23:00:00.000Z'],
  );
  assert.ok(times.every((t) => t.ok && t.endsAt.getTime() - t.startsAt.getTime() === 3_600_000));
});

test('a local time that a clock change skips is reported, not guessed', () => {
  // Sunday 2026-09-27 02:30 Melbourne (UTC+10) = 2026-09-26T16:30Z; 2026-10-04 02:30 does not exist.
  const start = new Date('2026-09-26T16:30:00Z');
  const times = seriesVisitTimes(start, new Date(start.getTime() + 3_600_000), MEL, 7, 3);
  assert.equal(times[0].ok, true);
  assert.deepEqual(times[1], { ok: false, local: '2026-10-04T02:30', reason: 'nonexistent' });
  assert.equal(times[2].ok, true);
});

/* ---------- booking ---------- */

test('a weekly series books every visit as an ordinary confirmed booking', async () => {
  const { service } = harness();
  const cal = await calendar(service);
  const { seriesId, appointments } = await service.bookSeries(CO_A, body(cal.id, FIRST, { staff_user_id: 'user-ana' }));
  assert.match(seriesId, /^[0-9a-f-]{36}$/);
  assert.equal(appointments.length, 4);
  assert.deepEqual(appointments.map((a) => a.seriesIndex), [1, 2, 3, 4]);
  assert.ok(appointments.every((a) => a.seriesId === seriesId && a.status === 'confirmed' && a.staffUserId === 'user-ana'));
  assert.equal(appointments[2].startsAt.toISOString(), '2027-04-05T23:00:00.000Z', 'still 9:00 after the clocks go back');
  assert.deepEqual((await service.listSeries(CO_A, seriesId)).map((a) => a.id), appointments.map((a) => a.id));
});

test('fortnightly and four-weekly series space the visits out', async () => {
  const { service } = harness();
  const cal = await calendar(service);
  const fortnight = await service.bookSeries(CO_A, body(cal.id, FIRST, { repeat_every: 'fortnight', repeat_count: 2 }));
  assert.equal(fortnight.appointments[1].startsAt.toISOString(), '2027-04-05T23:00:00.000Z');
  const monthly = await service.bookSeries(CO_A, body(cal.id, '2027-03-23T03:00:00.000Z', { repeat_every: 'four_weeks', repeat_count: 3 }));
  assert.deepEqual(monthly.appointments.map((a) => a.startsAt.toISOString().slice(0, 10)), ['2027-03-23', '2027-04-20', '2027-05-18']);
});

test('a clash on one visit books nothing and names the visit', async () => {
  const { service, storage } = harness();
  const cal = await calendar(service);
  const third = new Date('2027-04-05T23:30:00.000Z');
  await service.book(CO_A, {
    calendar_id: cal.id, customer_name: 'Other', customer_email: 'o@example.com',
    starts_at: third.toISOString(), ends_at: new Date(third.getTime() + 3_600_000).toISOString(),
  });
  const refused = await rejects(service.bookSeries(CO_A, body(cal.id, FIRST)));
  assert.equal(refused.status, 409);
  assert.match(refused.issues[0], /visit 3\b/);
  assert.doesNotMatch(refused.issues[0], /visit [124]\b/);
  const all = await storage.listAppointments(CO_A, cal.id, { from: new Date('2027-01-01Z'), to: new Date('2027-06-01Z') });
  assert.equal(all.length, 1, 'only the booking that was already there');
});

test('time off and clock changes are each named before anything is written', async () => {
  const { service, storage } = harness(new Date('2026-09-01T00:00:00Z'));
  const cal = await calendar(service);
  await service.addTimeOff(CO_A, 'user-ana', { starts_at: '2026-10-10T00:00:00Z', ends_at: '2026-10-12T00:00:00Z' });
  // Sundays 02:30 Melbourne from 2026-09-27: visit 2 does not exist (clocks go forward), visit 3 (2026-10-11) is time off.
  const refused = await rejects(
    service.bookSeries(CO_A, body(cal.id, '2026-09-26T16:30:00Z', { repeat_count: 3, staff_user_id: 'user-ana' })),
  );
  assert.equal(refused.status, 422);
  assert.equal(refused.issues.length, 2);
  assert.match(refused.issues[0], /^visit 2 \(2026-10-04 02:30\): .*does not exist/);
  assert.match(refused.issues[1], /^visit 3 .*away/);
  const all = await storage.listAppointments(CO_A, cal.id, { from: new Date('2026-09-01Z'), to: new Date('2026-12-01Z') });
  assert.equal(all.length, 0);
});

test('a series that starts in the past, or inside the notice period, is refused', async () => {
  const { service } = harness(new Date('2027-03-22T21:00:00Z'));
  const cal = await calendar(service, { min_notice_minutes: 120 });
  const refused = await rejects(service.bookSeries(CO_A, body(cal.id, FIRST)));
  assert.equal(refused.status, 422);
  assert.equal(refused.issues.length, 1);
  assert.match(refused.issues[0], /^visit 1 .*notice/);
  assert.equal((await rejects(service.bookSeries(CO_A, body(cal.id, '2027-03-22T20:00:00Z')))).status, 422);
});

test('the same idempotency key returns the same series, and a different body under it is refused', async () => {
  const { service, storage } = harness();
  const cal = await calendar(service);
  const options = { idempotencyKey: 'series-key-0001', actor: 'user:owner' };
  const first = await service.bookSeries(CO_A, body(cal.id, FIRST), options);
  const again = await service.bookSeries(CO_A, body(cal.id, FIRST), options);
  assert.equal(again.seriesId, first.seriesId);
  assert.deepEqual(again.appointments.map((a) => a.id), first.appointments.map((a) => a.id));
  const all = await storage.listAppointments(CO_A, cal.id, { from: new Date('2027-01-01Z'), to: new Date('2027-06-01Z') });
  assert.equal(all.length, 4, 'no second set of visits');
  assert.equal((await rejects(service.bookSeries(CO_A, body(cal.id, FIRST, { repeat_count: 3 }), options))).status, 409);
});

test('cancelling a series stops the visits still to come, from the visit asked for', async () => {
  let now = new Date('2026-12-14T00:00:00Z');
  const storage = createMemoryBookingStorage({ staff: [] });
  const service = createBookingService({ storage, now: () => now, enabled: true });
  const cal = await calendar(service);
  const { seriesId, appointments } = await service.bookSeries(CO_A, body(cal.id, FIRST));
  await service.cancel(CO_A, appointments[3].id, 'customer away');
  const cancelled = await service.cancelSeries(CO_A, seriesId, 'moving house', { fromVisit: 3 });
  assert.deepEqual(cancelled.map((a) => a.seriesIndex), [3], 'visit 4 was already cancelled');
  now = new Date('2027-03-25T00:00:00Z'); // visit 1 is over
  const rest = await service.cancelSeries(CO_A, seriesId);
  assert.deepEqual(rest.map((a) => a.seriesIndex), [2]);
  const after = await service.listSeries(CO_A, seriesId);
  assert.deepEqual(after.map((a) => a.status), ['confirmed', 'cancelled', 'cancelled', 'cancelled']);
  assert.ok(after.slice(1).every((a) => a.cancelledBy === 'owner'));
});

test('a series belongs to its company only', async () => {
  const { service } = harness();
  const cal = await calendar(service);
  const { seriesId } = await service.bookSeries(CO_A, body(cal.id, FIRST));
  assert.equal((await rejects(service.listSeries(CO_B, seriesId))).status, 404);
  assert.equal((await rejects(service.cancelSeries(CO_B, seriesId))).status, 404);
  assert.equal((await rejects(service.listSeries(CO_A, 'not-a-uuid'))).status, 422);
});

test('a live hold on a later visit blocks the entire repeat series, without consuming the hold', async () => {
  const { service, storage } = harness();
  const cal = await calendar(service), other = await calendar(service, { name: 'Other' });
  const held = await service.holdSlot(CO_A, { calendar_id: other.id, staff_user_id: 'user-ana',
    starts_at: '2027-04-05T23:00:00Z', ends_at: '2027-04-06T01:00:00Z' });
  const input = body(cal.id, FIRST, { staff_user_id: 'user-ana' });
  const refused = await rejects(service.bookSeries(CO_A, input));
  assert.equal(refused.status, 409);
  assert.match(refused.issues[0], /visit 3\b/);
  assert.equal((await storage.listAppointments(CO_A, cal.id, { from: new Date('2027-01-01Z'), to: new Date('2027-06-01Z') })).length, 0);
  assert.equal((await rejects(service.bookSeries(CO_A, {...input, hold_id: held.id}))).status,422);
  assert.equal(await service.releaseHold(CO_A, held.id), true);
  assert.equal((await service.bookSeries(CO_A, input)).appointments.length,4);
});
