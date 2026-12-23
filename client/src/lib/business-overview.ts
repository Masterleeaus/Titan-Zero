// Read-only overview projections. Counts describe only the bounded records read.
import { bookingRows, calendarRows, type Booking, type Calendar } from "./business-booking-form.ts";
import { invoiceBalance, type Invoice } from "./business-invoice-form.ts";

export const overviewLimits = { calendars: 5, bookings: 100, quotes: 100, jobs: 100, invoices: 50 } as const;
const dayMs = 86400000;
export function bookingWindow(now: number) {
  if (!Number.isFinite(now)) throw Error("Invalid overview time.");
  const end = now + 7 * dayMs;
  // Starts a day early so today's earlier bookings are read in every timezone, for the Today schedule (#1098).
  return { now, end, fromDay: new Date(now - dayMs).toISOString().slice(0, 10), toDay: new Date(end + dayMs).toISOString().slice(0, 10) };
}
/** The calendar day of an instant in a timezone, as YYYY-MM-DD. */
export function localDay(instant: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return get("year") + "-" + get("month") + "-" + get("day");
}
export type TodayBooking = { id: string; startsAt: string; endsAt: string; status: "confirmed" | "waitlisted"; calendar: string; timezone: string; serviceId: string | null; staffUserId: string | null };
function scopedRecords<T>(value: unknown, companyId: string, limit: number, statuses: readonly string[]): T[] {
  if (!companyId || !Array.isArray(value) || value.length > limit || value.some(row =>
    !row || typeof row !== "object" || row.companyId !== companyId ||
    typeof row.id !== "string" || !row.id || !statuses.includes(row.status)) ||
    new Set(value.map(row => row.id)).size !== value.length) throw Error("Business records could not be verified.");
  return value as T[];
}
export function quoteOverview(value: unknown, companyId: string) {
  const rows = scopedRecords<{ status: string; expiresAt: string | null; workOrderId: string | null }>(value, companyId, overviewLimits.quotes, ["draft", "sent", "approved", "declined", "expired"]);
  if (rows.some(row => row.workOrderId !== null && (typeof row.workOrderId !== "string" || !row.workOrderId))) throw Error("Quote linkage unavailable.");
  return { reviewed: rows.length, limited: rows.length === overviewLimits.quotes, sent: rows.filter(row => row.status === "sent").length, drafts: rows.filter(row => row.status === "draft").length, approvedUnlinked: rows.filter(row => row.status === "approved" && row.workOrderId === null).length };
}
export function jobOverview(value: unknown, companyId: string) {
  const rows = scopedRecords<{ status: string }>(value, companyId, overviewLimits.jobs, ["draft", "scheduled", "in_progress", "completed", "cancelled"]);
  return { reviewed: rows.length, limited: rows.length === overviewLimits.jobs, active: rows.filter(row => row.status === "scheduled" || row.status === "in_progress").length, drafts: rows.filter(row => row.status === "draft").length, inProgress: rows.filter(row => row.status === "in_progress").length };
}
export function invoiceOverview(value: unknown, companyId: string, now: number) {
  if (!Number.isFinite(now)) throw Error("Invalid overview time.");
  const rows = scopedRecords<Invoice>(value, companyId, overviewLimits.invoices, ["draft", "sent", "partial", "overdue", "paid", "void"]);
  const totals = new Map<string, { currency: string; outstanding: number; recordedPaid: number }>();
  let unpaid = 0, pastDue = 0, drafts = 0;
  for (const row of rows) {
    const balance = invoiceBalance(row);
    if (typeof row.currency !== "string" || !/^[A-Z]{3}$/.test(row.currency)) throw Error("Invoice currency unavailable.");
    if (row.dueAt !== null && (typeof row.dueAt !== "string" || !Number.isFinite(Date.parse(row.dueAt)))) throw Error("Invoice due date unavailable.");
    if (row.status === "draft") { drafts++; continue; }
    if (row.status === "void") continue;
    const total = totals.get(row.currency) ?? { currency: row.currency, outstanding: 0, recordedPaid: 0 };
    if (["sent", "partial", "overdue"].includes(row.status) && balance > 0) {
      unpaid++;
      total.outstanding += balance;
      if (row.status === "overdue" || (row.dueAt !== null && Date.parse(row.dueAt) < now)) pastDue++;
    }
    total.recordedPaid += row.paidCents;
    totals.set(row.currency, total);
  }
  return { reviewed: rows.length, limited: rows.length === overviewLimits.invoices, unpaid, pastDue, drafts, totals: [...totals.values()].sort((a,b) => a.currency.localeCompare(b.currency)) };
}
export function bookingOverview(calendars: Calendar[], pages: { calendarId: number; rows: Booking[] }[], now: number) {
  const all = calendarRows(calendars);
  const chosen = all.slice(0, overviewLimits.calendars);
  const { end } = bookingWindow(now);
  if (pages.length !== chosen.length || new Set(pages.map(page => page.calendarId)).size !== pages.length || chosen.some(calendar => !pages.some(page => page.calendarId === calendar.id))) throw Error("Calendar coverage unavailable.");
  let confirmed = 0, waitlisted = 0, reviewed = 0, limited = all.length > chosen.length;
  const next: { id: string; startsAt: string; calendar: string; timezone: string; serviceId: string | null }[] = [];
  const today: TodayBooking[] = [];
  const seenBookings = new Set<string>();
  for (const calendar of chosen) {
    const page = pages.find(item => item.calendarId === calendar.id)!;
    const rows = bookingRows(page.rows, calendar.id);
    if (rows.length > overviewLimits.bookings) throw Error("Booking page exceeds overview limit.");
    reviewed += rows.length;
    if (rows.length === overviewLimits.bookings) limited = true;
    for (const row of rows) {
      // Concurrent calendar reads can disagree about a moved booking. Do not double-count it.
      if (seenBookings.has(row.id)) throw Error("Calendar coverage unavailable.");
      seenBookings.add(row.id);
      const start = Date.parse(row.startsAt);
      // Today means the calendar's own day, so a Melbourne calendar shows Melbourne's today.
      if (row.status !== "cancelled" && localDay(start, calendar.timezone) === localDay(now, calendar.timezone)) {
        today.push({ id: row.id, startsAt: row.startsAt, endsAt: row.endsAt, status: row.status, calendar: calendar.name, timezone: calendar.timezone, serviceId: row.serviceId ?? null, staffUserId: row.staffUserId ?? null });
      }
      if (start < now || start >= end) continue;
      if (row.status === "waitlisted") waitlisted++;
      if (row.status === "confirmed") {
        confirmed++;
        next.push({ id: row.id, startsAt: row.startsAt, calendar: calendar.name, timezone: calendar.timezone, serviceId: row.serviceId ?? null });
      }
    }
  }
  next.sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  today.sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  const todayConfirmed = today.filter(row => row.status === "confirmed").length;
  return { confirmed, waitlisted, reviewed, limited, calendarsReviewed: chosen.length, calendarsAvailable: all.length, next: next.slice(0, 3), today, todayConfirmed };
}
