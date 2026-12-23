// Command dashboard At a Glance and Today view models (#1098). No network, no samples.
import test from "node:test";
import assert from "node:assert/strict";
import { bookingOverview, bookingWindow, localDay } from "../../client/src/lib/business-overview.ts";
import { nameMap, nextUp, timeLabel, todayRows, todayTone, toneLabel } from "../../client/src/lib/command-glance.ts";

const MEL = "Australia/Melbourne";
// 2026-12-17 12:00Z is 23:00 on 17 Dec in Melbourne (UTC+11); Melbourne's 17 Dec runs 16 Dec 13:00Z to 17 Dec 13:00Z.
const now = Date.parse("2026-12-17T12:00:00Z");
const calendar = (id, timezone = MEL) => ({ id, name: "Calendar " + id, timezone });
const booking = (id, calendarId, status, startsAt, extra = {}) => ({
  id, calendarId, status, version: 1, startsAt, endsAt: new Date(Date.parse(startsAt) + 3600000).toISOString(),
  serviceId: null, staffUserId: null, ...extra,
});
const SVC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ANA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("today is the calendar's own day, so earlier bookings that day still show", () => {
  assert.equal(localDay(now, MEL), "2026-12-17");
  assert.equal(localDay(now, "UTC"), "2026-12-17");
  assert.equal(localDay(Date.parse("2026-12-16T14:00:00Z"), MEL), "2026-12-17");
  assert.equal(bookingWindow(now).fromDay, "2026-12-16", "the read starts a day early");
  const rows = [
    booking("early", 1, "confirmed", "2026-12-16T21:00:00Z"), // 08:00 Melbourne, already over
    booking("late", 1, "confirmed", "2026-12-17T11:30:00Z"), // 22:30 Melbourne, running now
    booking("wait", 1, "waitlisted", "2026-12-16T23:00:00Z"),
    booking("gone", 1, "cancelled", "2026-12-17T01:00:00Z"),
    booking("tomorrow", 1, "confirmed", "2026-12-17T13:00:00Z"), // 00:00 on 18 Dec in Melbourne
  ];
  const result = bookingOverview([calendar(1)], [{ calendarId: 1, rows }], now);
  assert.deepEqual(result.today.map((r) => r.id), ["early", "wait", "late"]);
  assert.equal(result.todayConfirmed, 2);
  assert.equal(result.confirmed, 1, "the 7-day count still starts from now");
  assert.deepEqual(result.next.map((r) => r.id), ["tomorrow"]);
});

test("each calendar uses its own timezone for today", () => {
  const rows = [booking("utc-morning", 2, "confirmed", "2026-12-17T09:00:00Z")];
  const result = bookingOverview([calendar(1), calendar(2, "UTC")], [{ calendarId: 1, rows: [] }, { calendarId: 2, rows }], now);
  assert.deepEqual(result.today.map((r) => r.id), ["utc-morning"]);
});

test("rows describe the booked time only, never completion, and never guess names", () => {
  const base = { startsAt: "2026-12-17T11:00:00Z", endsAt: "2026-12-17T12:30:00Z", status: "confirmed" };
  assert.equal(todayTone(base, now), "during");
  assert.equal(todayTone({ ...base, endsAt: "2026-12-17T12:00:00Z" }, now), "past");
  assert.equal(todayTone({ ...base, startsAt: "2026-12-17T12:30:00Z", endsAt: "2026-12-17T13:00:00Z" }, now), "upcoming");
  // A booked time that has passed says nothing about whether the clean happened.
  for (const label of Object.values(toneLabel)) assert.doesNotMatch(label, /finished|complete|done|in progress/i);
  assert.equal(toneLabel.past, "Scheduled time has passed");
  assert.equal(toneLabel.during, "Within its scheduled time");
  assert.equal(todayTone({ ...base, status: "waitlisted" }, now), "waitlisted");

  const today = [
    { id: "1", ...base, calendar: "Main", timezone: MEL, serviceId: SVC, staffUserId: ANA },
    { id: "2", ...base, calendar: "Main", timezone: MEL, serviceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", staffUserId: null },
    { id: "3", ...base, calendar: "Main", timezone: MEL, serviceId: null, staffUserId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
  ];
  const named = todayRows(today, now, { services: nameMap([{ id: SVC, name: " Regular clean " }]), staff: nameMap([{ id: ANA, name: "Ana R." }]) });
  assert.deepEqual(named.map((r) => [r.time, r.service, r.staff]), [
    ["22:00", "Regular clean", "Ana R."], ["22:00", "Service", "Unassigned"], ["22:00", "Booking", "Assigned staff"],
  ]);
  const unread = todayRows(today, now, { services: null, staff: null });
  assert.deepEqual(unread.map((r) => r.service), ["Service", "Service", "Booking"]);
});

test("next up names the day, time and service in the calendar's timezone", () => {
  assert.equal(nextUp(undefined, null, now), null);
  const later = { startsAt: "2026-12-17T12:30:00Z", calendar: "Main", timezone: MEL, serviceId: SVC };
  assert.deepEqual(nextUp(later, nameMap([{ id: SVC, name: "Deep clean" }]), now), { time: "23:30", day: "Today", timezone: MEL, service: "Deep clean", where: "Main" });
  const tomorrow = nextUp({ ...later, startsAt: "2026-12-17T22:00:00Z" }, null, now);
  assert.equal(tomorrow.day, "Fri, 18 Dec");
  assert.equal(tomorrow.time, "09:00");
  assert.equal(tomorrow.service, "Service");
  assert.equal(timeLabel("2026-12-17T03:05:00Z", MEL), "14:05");
});
