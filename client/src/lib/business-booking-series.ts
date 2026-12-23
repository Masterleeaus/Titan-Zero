import {
  bookingBase, bookingRows, bookingsPath, createOperation, verifyBookingReceipt,
  type Availability, type Booking, type Operation, type Selection,
} from "./business-booking-form.ts";

export type RepeatEvery = "week" | "fortnight" | "four_weeks";
export const seriesPath = bookingBase + "/series";
const STEPS: Record<RepeatEvery, number> = { week: 7, fortnight: 14, four_weeks: 28 };
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type SeriesBooking = Booking & { seriesId: string; seriesIndex: number };
export type BookingSeries = { seriesId: string; appointments: SeriesBooking[] };

export function repeatCountLimit(every: RepeatEvery): number {
  if (!Object.hasOwn(STEPS, every)) throw new Error("Choose weekly, fortnightly or every four weeks.");
  return Math.min(26, Math.floor(364 / STEPS[every]) + 1);
}

export function seriesReadPath(id: string): string {
  if (typeof id !== "string" || !UUID.test(id)) throw new Error("Invalid repeating booking identifier.");
  return seriesPath + "/" + id;
}

export function createSeriesOperation(
  availability: Availability, selection: Selection, timezone: string, start: string,
  contact: {name: string; email: string; phone: string}, repeatEvery: RepeatEvery, repeatCount: number, key: string,
): Operation {
  if (!Number.isSafeInteger(repeatCount) || repeatCount < 2 || repeatCount > repeatCountLimit(repeatEvery)) {
    throw new Error("Choose a valid number of repeat visits, including the first.");
  }
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(key)) throw new Error("Invalid repeat booking retry key.");
  const ordinary = createOperation(availability, selection, timezone, start, contact, key);
  return Object.freeze({
    method: "POST", path: seriesPath,
    body: Object.freeze({ ...ordinary.body, repeatEvery, repeatCount }),
    key: ordinary.key,
  });
}

/** Local wall-clock representation for receipt validation only. It is not an availability calculation. */
function wallEpoch(value: string, zone: string): number {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) throw new Error("Invalid repeat booking timestamp.");
  const parts = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const get = (name: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === name)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"), get("fractionalSecond"));
}

/** The current series may have moved/cancelled visits; only validate shape and scope here. */
export function checkedSeries(value: BookingSeries, calendarId: number, expectedId?: string): BookingSeries {
  if (!value || typeof value.seriesId !== "string" || !UUID.test(value.seriesId) ||
      (expectedId !== undefined && expectedId !== value.seriesId) ||
      !Array.isArray(value.appointments) || value.appointments.length < 2 || value.appointments.length > 26) {
    throw new Error("Repeating booking data unavailable. Reconcile from the booking list.");
  }
  bookingRows(value.appointments, calendarId);
  if (value.appointments.some((row, i) => row.seriesId !== value.seriesId || row.seriesIndex !== i + 1)) {
    throw new Error("Repeating booking sequence changed. Reconcile from the booking list.");
  }
  return value;
}

/** Replay may return changed records; never treat changed/cross-series data as a fresh success. */
export function verifySeriesReceipt(value: BookingSeries, op: Operation, calendarId: number, timezone: string): BookingSeries {
  checkedSeries(value, calendarId);
  const body = op.body;
  const every = body.repeatEvery as RepeatEvery;
  const count = body.repeatCount;
  const starts = body.startsAt, ends = body.endsAt;
  const fail = () => { throw new Error("Repeating booking response does not match the requested visits. Reconcile before continuing."); };
  if (op.method !== "POST" || op.path !== seriesPath || body.calendarId !== calendarId ||
      !Object.hasOwn(STEPS, every) || typeof count !== "number" || !Number.isSafeInteger(count) ||
      count !== value.appointments.length || count > repeatCountLimit(every) ||
      typeof starts !== "string" || typeof ends !== "string") return fail();
  const firstWall = wallEpoch(starts, timezone);
  const duration = Date.parse(ends) - Date.parse(starts);
  for (const [i, row] of value.appointments.entries()) {
    if ((i === 0 && Date.parse(row.startsAt) !== Date.parse(starts)) ||
        wallEpoch(row.startsAt, timezone) !== firstWall + i * STEPS[every] * DAY_MS ||
        Date.parse(row.endsAt) - Date.parse(row.startsAt) !== duration) return fail();
    // Reuse the single-create receipt contract for immutable identity, version, server price and staff.
    verifyBookingReceipt(row, { ...op, path: bookingsPath, body: { ...body, startsAt: row.startsAt, endsAt: row.endsAt } }, calendarId);
  }
  return value;
}
