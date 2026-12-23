// availability.read on canonical booking availability (#489): argument checks, calendar choice, the calendar-local
// day range, and the slots kept and shaped for an agent. A fake booking service stands in for the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadToolDefinitions } from '../../server/workforce/tools/read-handlers.ts';
import {
  AVAILABILITY_MAX_SLOTS,
  canonicalAvailabilityDefinition,
  localDayRange,
  parseAvailabilityArgs,
} from '../../server/workforce/tools/canonical-availability-read.ts';

const A = '11111111-1111-4111-8111-111111111111';
const SERVICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ctx = (companyId) => ({ companyId, signal: new AbortController().signal });

function fakeBinding(calendars, slots = [], busy = []) {
  const calls = { runs: [], availability: [] };
  const service = {
    async listCalendars(companyId) {
      calls.listed = companyId;
      return calendars;
    },
    async getAvailability(companyId, calendarId, query) {
      calls.availability.push({ companyId, calendarId, query });
      const calendar = calendars.find((c) => c.id === calendarId);
      return { calendarId, timezone: calendar.timezone, durationMinutes: query.duration_minutes ?? 60, slots, busy };
    },
  };
  return { calls, binding: { async run(companyId, work) { calls.runs.push(companyId); return work(service); } } };
}

const melbourne = { id: 'cal-1', name: 'Main', timezone: 'Australia/Melbourne' };

test('the local day runs from local midnight to the next local midnight, across a daylight saving change too', () => {
  // Melbourne is UTC+11 in January.
  assert.deepEqual(localDayRange({ year: 2027, month: 1, day: 11 }, 'Australia/Melbourne'), {
    from: '2027-01-10T13:00:00.000Z',
    to: '2027-01-11T13:00:00.000Z',
  });
  // 4 April 2027: Melbourne goes from UTC+11 back to UTC+10, so the day is 25 hours long.
  assert.deepEqual(localDayRange({ year: 2027, month: 4, day: 4 }, 'Australia/Melbourne'), {
    from: '2027-04-03T13:00:00.000Z',
    to: '2027-04-04T14:00:00.000Z',
  });
  // Month end rolls over.
  assert.equal(localDayRange({ year: 2027, month: 1, day: 31 }, 'UTC').to, '2027-02-01T00:00:00.000Z');
});

test('arguments: a real date is required; the rest are optional, checked, and never echoed back', () => {
  assert.equal(parseAvailabilityArgs({ date: '2027-01-11' }).calendarId, null);
  assert.throws(() => parseAvailabilityArgs({}), /YYYY-MM-DD/);
  assert.throws(() => parseAvailabilityArgs({ date: '2027-02-30' }), /YYYY-MM-DD/);
  assert.throws(() => parseAvailabilityArgs({ date: '11/01/2027' }), /YYYY-MM-DD/);
  assert.throws(() => parseAvailabilityArgs({ date: '2027-01-11', serviceId: 'cleaning' }), /serviceId/);
  assert.throws(() => parseAvailabilityArgs({ date: '2027-01-11', durationMinutes: 4 }), /5 to 480/);
  assert.throws(() => parseAvailabilityArgs({ date: '2027-01-11', calendarId: 'a b' }), /calendarId/);
  assert.throws(() => parseAvailabilityArgs({ date: '2027-01-11', companyId: A }), /Unknown availability field: companyId/);
  assert.equal(parseAvailabilityArgs({ date: '2027-01-11', serviceId: SERVICE.toUpperCase() }).serviceId, SERVICE);
});

test('one calendar: free slots for that local day, with local times, inside one binding run for the caller', async () => {
  const slots = [
    { start: '2027-01-10T22:00:00.000Z', end: '2027-01-10T23:00:00.000Z' },
    { start: '2027-01-11T00:00:00.000Z', end: '2027-01-11T01:00:00.000Z' },
  ];
  const { binding, calls } = fakeBinding([melbourne], slots, [{ start: '2027-01-10T23:00:00.000Z', end: '2027-01-11T00:00:00.000Z' }]);
  const out = await canonicalAvailabilityDefinition(binding).handler({ date: '2027-01-11', serviceId: SERVICE }, ctx(A));
  assert.deepEqual(calls.runs, [A]);
  assert.equal(calls.listed, A);
  assert.deepEqual(calls.availability, [
    { companyId: A, calendarId: 'cal-1', query: { from: '2027-01-10T13:00:00.000Z', to: '2027-01-11T13:00:00.000Z', service_id: SERVICE } },
  ]);
  assert.deepEqual(out, {
    date: '2027-01-11',
    calendarId: 'cal-1',
    calendarName: 'Main',
    timezone: 'Australia/Melbourne',
    durationMinutes: 60,
    slots: [
      { start: slots[0].start, end: slots[0].end, localStart: '09:00', localEnd: '10:00' },
      { start: slots[1].start, end: slots[1].end, localStart: '11:00', localEnd: '12:00' },
    ],
    count: 2,
    truncated: false,
    busyCount: 1,
    note: 'free slots: working hours minus confirmed bookings, live temporary holds and the calendar buffer',
  });
});

test('several calendars and none named: the agent is asked to choose, and no availability is read', async () => {
  const { binding, calls } = fakeBinding([melbourne, { id: 'cal-2', name: 'Van 2', timezone: 'UTC' }]);
  const out = await canonicalAvailabilityDefinition(binding).handler({ date: '2027-01-11' }, ctx(A));
  assert.equal(out.calendarChoiceNeeded, true);
  assert.deepEqual(out.calendars, [{ id: 'cal-1', name: 'Main' }, { id: 'cal-2', name: 'Van 2' }]);
  assert.equal(calls.availability.length, 0);
  const named = await canonicalAvailabilityDefinition(binding).handler({ date: '2027-01-11', calendarId: 'cal-2', durationMinutes: 30 }, ctx(A));
  assert.equal(named.calendarId, 'cal-2');
  assert.deepEqual(calls.availability[0].query, { from: '2027-01-11T00:00:00.000Z', to: '2027-01-12T00:00:00.000Z', duration_minutes: 30 });
});

test('an unknown calendar is refused; no calendar at all says so', async () => {
  await assert.rejects(canonicalAvailabilityDefinition(fakeBinding([melbourne]).binding).handler({ date: '2027-01-11', calendarId: 'cal-9' }, ctx(A)), /Calendar not found/);
  const none = await canonicalAvailabilityDefinition(fakeBinding([]).binding).handler({ date: '2027-01-11' }, ctx(A));
  assert.deepEqual(none, { date: '2027-01-11', calendars: [], note: 'this business has no booking calendar' });
});

test('slots are capped and the cut is reported', async () => {
  const many = Array.from({ length: AVAILABILITY_MAX_SLOTS + 4 }, (_, i) => {
    const start = new Date(Date.UTC(2027, 0, 11, 0, 5 * i));
    return { start: start.toISOString(), end: new Date(start.getTime() + 300_000).toISOString() };
  });
  const out = await canonicalAvailabilityDefinition(fakeBinding([{ ...melbourne, timezone: 'UTC' }], many).binding).handler({ date: '2027-01-11' }, ctx(A));
  assert.equal(out.count, AVAILABILITY_MAX_SLOTS);
  assert.equal(out.truncated, true);
});

test('a missing company or bad input opens no binding run', async () => {
  const { binding, calls } = fakeBinding([melbourne]);
  const def = canonicalAvailabilityDefinition(binding);
  await assert.rejects(def.handler({ date: '2027-01-11' }, ctx('')), /companyId is required/);
  await assert.rejects(def.handler({ date: 'tomorrow' }, ctx(A)), /YYYY-MM-DD/);
  assert.equal(calls.runs.length, 0);
  assert.equal(def.access, 'read');
  assert.equal(def.id, 'availability.read');
});

test('production composition preserves canonical availability with both tenant bindings', async () => {
  const { binding, calls } = fakeBinding([melbourne], [
    { start: '2027-01-10T22:00:00.000Z', end: '2027-01-10T23:00:00.000Z' },
  ]);
  let genericCalls = 0;
  const generic = { async run() { genericCalls++; throw Error('generic group binding must not replace canonical availability'); } };
  const defs = createReadToolDefinitions({}, undefined, generic, binding);
  assert.equal(defs.filter(d => d.id === 'availability.read').length, 1);
  const tool = defs.find(d => d.id === 'availability.read');
  const result = await tool.handler({ date: '2027-01-11', durationMinutes: 60 }, ctx(A));
  assert.equal(result.calendarId, melbourne.id);
  assert.equal(result.slots[0].localStart, '09:00');
  assert.deepEqual(calls.runs, [A]);
  assert.equal(genericCalls, 0);
  // Other group reads must still use their own tenant binding.
  await assert.rejects(defs.find(d => d.id === 'work_orders.list').handler({}, ctx(A)), /generic group binding/);
  assert.equal(genericCalls, 1);
});
