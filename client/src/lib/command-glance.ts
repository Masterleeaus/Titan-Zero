// Command dashboard "At a Glance" and "Today" view models (#1098). Read-only: built from the bounded overview reads,
// never from samples. A name that cannot be resolved stays unnamed rather than being guessed.
import type { TodayBooking } from "./business-overview.ts";

// Tones describe the booked time only. Whether a clean actually started or finished comes from job and visit
// records, never from the clock, so a missed clean is never shown as done.
export type TodayTone = "past" | "during" | "upcoming" | "waitlisted";
export type TodayRow = { id: string; time: string; timezone: string; tone: TodayTone; service: string; where: string; staff: string };

export function timeLabel(instant: string, timezone: string) {
  return new Intl.DateTimeFormat("en-AU", { timeZone: timezone, hour: "numeric", minute: "2-digit", hour12: false }).format(new Date(instant));
}

/** Where now sits against the booked time: after it, within it or before it. A waitlisted booking has no booked time. */
export function todayTone(row: Pick<TodayBooking, "startsAt" | "endsAt" | "status">, now: number): TodayTone {
  if (row.status === "waitlisted") return "waitlisted";
  if (Date.parse(row.endsAt) <= now) return "past";
  if (Date.parse(row.startsAt) <= now) return "during";
  return "upcoming";
}

export const toneLabel: Record<TodayTone, string> = {
  past: "Scheduled time has passed",
  during: "Within its scheduled time",
  upcoming: "Scheduled later today",
  waitlisted: "Waitlisted",
};

export function todayRows(
  rows: TodayBooking[],
  now: number,
  names: { services: ReadonlyMap<string, string> | null; staff: ReadonlyMap<string, string> | null },
): TodayRow[] {
  return rows.map(row => ({
    id: row.id,
    time: timeLabel(row.startsAt, row.timezone),
    timezone: row.timezone,
    tone: todayTone(row, now),
    service: row.serviceId === null ? "Booking" : names.services?.get(row.serviceId) ?? "Service",
    where: row.calendar,
    staff: row.staffUserId === null ? "Unassigned" : names.staff?.get(row.staffUserId) ?? "Assigned staff",
  }));
}

/** Names by id from verified rows. Null when the read failed, so callers can say the names are unavailable. */
export function nameMap(rows: ReadonlyArray<{ id: string; name: string }> | undefined): ReadonlyMap<string, string> | null {
  if (!rows) return null;
  return new Map(rows.filter(row => row.name.trim() !== "").map(row => [row.id, row.name.trim()]));
}

export type NextUp = { time: string; day: string; timezone: string; service: string; where: string } | null;

export function nextUp(next: { startsAt: string; calendar: string; timezone: string; serviceId: string | null } | undefined, services: ReadonlyMap<string, string> | null, now: number): NextUp {
  if (!next) return null;
  const sameDay = new Intl.DateTimeFormat("en-CA", { timeZone: next.timezone, dateStyle: "short" });
  const isToday = sameDay.format(new Date(next.startsAt)) === sameDay.format(new Date(now));
  return {
    time: timeLabel(next.startsAt, next.timezone),
    day: isToday ? "Today" : new Intl.DateTimeFormat("en-AU", { timeZone: next.timezone, weekday: "short", day: "numeric", month: "short" }).format(new Date(next.startsAt)),
    timezone: next.timezone,
    service: next.serviceId === null ? "Booking" : services?.get(next.serviceId) ?? "Service",
    where: next.calendar,
  };
}
