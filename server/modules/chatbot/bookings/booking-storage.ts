/**
 * Storage contract for the chatbot bookings slice.
 *
 * Every method takes companyId as its first argument, runs requireCompanyId() on it, and reads or
 * writes only rows that carry it. Overlap checks and status changes are compare-and-set operations
 * inside the storage, so two concurrent bookings for one slot cannot both succeed. The PHP book()
 * did a plain insert with no check at all.
 *
 * createMemoryBookingStorage() is for tests and local runs. The Drizzle implementation of this same interface is
 * createDrizzleBookingStorage() in drizzle-booking-storage.ts, over the tables in ../db/bookings.ts.
 */
import { randomUUID } from "node:crypto";
import { requireCompanyId } from "../chatbot-scope.ts";
import { intervalsConflict, reservationEligible } from "./availability.ts";
import type { IdempotentOperation } from "./idempotency.ts";
import type {
  AppointmentRecord,
  AppointmentStatus,
  CancelActor,
  CatalogueService,
  CalendarRecord,
  NewAppointment,
  NewCalendar,
  NewReminder,
  NewStaffHours,
  NewTimeOff,
  ReminderRecord,
  StaffHoursRecord,
  TimeOffRecord,
  HoldRecord,
  NewHold,
} from "./types.ts";

/**
 * Guard for a confirmed-slot check. The calendar must match, and the buffer applies to the new interval. With
 * staffUserId set, the staff member must also be free across every calendar of the company (#630), with the same
 * buffer, and their time off (#630, migration 0055) blocks the slot too. For a status change or a move, storage reads
 * the staff member from the stored row, not from the guard.
 */
export interface OverlapGuard {
  calendarId: string;
  startsAt: Date;
  endsAt: Date;
  bufferMs: number;
  staffUserId?: string | null;
  /**
   * The hold this write turns into a booking (#630). It must be live and cover exactly this calendar, staff member
   * and time; it does not count as a conflict, and the write releases it. Other live holds always conflict.
   */
  holdId?: string | null;
}

/**
 * A repeat-request ledger entry (#630, table chatbot_booking_requests). Written in the same step as the write it
 * belongs to. If the (operation, actor, key) entry already exists, the write is undone and the result is
 * duplicate_request, so the service can replay the stored booking instead.
 */
export interface BookingRequestEntry {
  operation: IdempotentOperation;
  actor: string;
  key: string;
  /** requestFingerprint() of the request, 64 lowercase hex characters. */
  hash: string;
}

export interface StoredBookingRequest {
  requestHash: string;
  appointmentId: string;
}

export type InsertAppointmentResult =
  | { ok: true; record: AppointmentRecord }
  | { ok: false; reason: "calendar_not_found" | "overlap" | "duplicate_request" | "hold_invalid" };

/** Cross-process protection against exhausting a company's calendar with temporary holds. */
export const MAX_COMPANY_LIVE_HOLDS = 100;
/** A hold placed (#630), or why not. */
export type InsertHoldResult =
  | { ok: true; hold: HoldRecord }
  | { ok: false; reason: "calendar_not_found" | "overlap" | "hold_capacity" };

/**
 * A repeating booking (#706, booking side): every visit is written, or none is. overlap lists the 0-based positions of
 * the visits that clash with a confirmed booking or time off, so the caller can name them.
 */
export type InsertSeriesResult =
  | { ok: true; records: AppointmentRecord[] }
  | { ok: false; reason: "calendar_not_found" | "duplicate_request" }
  | { ok: false; reason: "overlap"; positions: number[] };

export type TransitionResult =
  | { ok: true; record: AppointmentRecord }
  | { ok: false; reason: "not_found" | "stale_status" | "overlap" | "duplicate_request" | "visit_review" | "visit_busy" };

export interface TransitionChange {
  from: AppointmentStatus;
  to: AppointmentStatus;
  reason: string | null;
  /** Set when moving into confirmed. Null for cancellations and waitlist moves. */
  guard: OverlapGuard | null;
  /** When set, the row must still be at this version (#630). Otherwise the result is stale_status. */
  expectedVersion?: number | null;
  /** Who cancelled, when to is cancelled (#630). */
  cancelledBy?: CancelActor | null;
  request?: BookingRequestEntry | null;
}

/** A move of a confirmed appointment to a new time (#630). */
export interface RescheduleChange {
  /** The start the caller read. A row that moved since then is stale, so two moves never both win. */
  expectedStartsAt: Date;
  startsAt: Date;
  endsAt: Date;
  /** Checked against other confirmed appointments only. The moving row never conflicts with itself. */
  guard: OverlapGuard;
  /** When set, the row must still be at this version. Otherwise the result is stale. */
  expectedVersion?: number | null;
  request?: BookingRequestEntry | null;
}

export type SaveStaffHoursResult =
  | { ok: true; record: StaffHoursRecord }
  | { ok: false; reason: "version_conflict" };

export type RescheduleResult =
  | { ok: true; record: AppointmentRecord }
  | { ok: false; reason: "not_found" | "stale" | "overlap" | "duplicate_request" | "visit_review" | "visit_busy" };

/** An owner's edit of a calendar's settings (#630): stale when the version moved on since the owner read it. */
export type UpdateCalendarResult =
  | { ok: true; calendar: CalendarRecord }
  | { ok: false; reason: "not_found" | "stale" };

export interface BookingStorage {
  insertCalendar(companyId: string, input: NewCalendar, now: Date): Promise<CalendarRecord>;
  /** Replaces a calendar's settings when its version still equals expectedVersion, and bumps the version (#630). */
  updateCalendar(
    companyId: string,
    id: string,
    input: NewCalendar,
    expectedVersion: number,
    now: Date,
  ): Promise<UpdateCalendarResult>;
  findCalendar(companyId: string, id: string): Promise<CalendarRecord | null>;
  listCalendars(companyId: string): Promise<CalendarRecord[]>;

  /**
   * Inserts an appointment. When guard is set, the insert only happens if no confirmed appointment on the
   * same calendar conflicts with it. The check and the insert run as one step.
   */
  insertAppointment(
    companyId: string,
    input: NewAppointment,
    guard: OverlapGuard | null,
    now: Date,
    request?: BookingRequestEntry | null,
  ): Promise<InsertAppointmentResult>;
  /**
   * Inserts every visit of a repeating booking in one step (#706): all share the calendar and staff member, and each is
   * checked against its own guard. Nothing is written when any visit clashes. The ledger entry points at the first visit.
   */
  insertSeries(
    companyId: string,
    inputs: NewAppointment[],
    guards: OverlapGuard[],
    now: Date,
    request?: BookingRequestEntry | null,
  ): Promise<InsertSeriesResult>;
  /** The visits of one repeating booking, in visit order (#706). Empty when the series is not this company's. */
  listSeries(companyId: string, seriesId: string): Promise<AppointmentRecord[]>;
  /** The ledger entry for one company, operation, actor and key, or null (#630). */
  findBookingRequest(
    companyId: string,
    operation: IdempotentOperation,
    actor: string,
    key: string,
  ): Promise<StoredBookingRequest | null>;
  findAppointment(companyId: string, id: string): Promise<AppointmentRecord | null>;
  /** Appointments of any status whose time range overlaps [from, to). */
  listAppointments(
    companyId: string,
    calendarId: string,
    range: { from: Date; to: Date },
  ): Promise<AppointmentRecord[]>;
  transitionAppointment(
    companyId: string,
    id: string,
    change: TransitionChange,
    now: Date,
  ): Promise<TransitionResult>;
  /**
   * Moves a confirmed appointment. Only happens while the row is still confirmed, still starts at
   * expectedStartsAt, and the new time does not conflict with another confirmed appointment. One step.
   */
  rescheduleAppointment(
    companyId: string,
    id: string,
    change: RescheduleChange,
    now: Date,
  ): Promise<RescheduleResult>;

  /**
   * Confirmed appointments with this staff member on any calendar of the company, overlapping [from, to) (#630).
   */
  listStaffAppointments(companyId: string, staffUserId: string, range: { from: Date; to: Date }): Promise<AppointmentRecord[]>;
  /** A service from the company's catalogue (business_services), active or not, or null (#630). */
  findService(companyId: string, serviceId: string): Promise<CatalogueService | null>;
  /** True when the user is an active, undeleted member of the company (#630). */
  isActiveStaff(companyId: string, userId: string): Promise<boolean>;

  /** The staff member's own weekly hours, or null when only the calendar's hours apply (#630, migration 0055). */
  findStaffHours(companyId: string, staffUserId: string): Promise<StaffHoursRecord | null>;
  /**
   * Stores the staff member's weekly hours and raises the version. With expectedVersion, only while the stored row
   * still has that version (a missing row is a conflict too). Without it, the hours are written whatever is stored.
   */
  saveStaffHours(
    companyId: string,
    staffUserId: string,
    input: NewStaffHours,
    expectedVersion: number | undefined,
    now: Date,
  ): Promise<SaveStaffHoursResult>;
  /** Removes the staff member's own hours, so only the calendar's apply again. False when none were stored. */
  deleteStaffHours(companyId: string, staffUserId: string): Promise<boolean>;
  /** The staff member's time off overlapping [from, to), earliest first. */
  listTimeOff(companyId: string, staffUserId: string, range: { from: Date; to: Date }): Promise<TimeOffRecord[]>;
  /**
   * Adds time off. Taken under the same per-staff lock as a booking, so a booking and the time off that covers it
   * never both slip through. Existing bookings are left as they are.
   */
  insertTimeOff(companyId: string, input: NewTimeOff, now: Date): Promise<TimeOffRecord>;
  /** False when no such time off belongs to this staff member in the company. */
  deleteTimeOff(companyId: string, staffUserId: string, id: string): Promise<boolean>;

  /**
   * Places a hold (#630). Under the same calendar and staff locks as a booking: refused when it overlaps a confirmed
   * booking, time off or another live hold, with the calendar buffer.
   */
  insertHold(companyId: string, input: NewHold, now: Date): Promise<InsertHoldResult>;
  findHold(companyId: string, id: string): Promise<HoldRecord | null>;
  /** Lets a live hold go. False when it is missing, already released or already expired. */
  releaseHold(companyId: string, id: string, now: Date): Promise<boolean>;
  /** Live holds overlapping [from, to) on this calendar or, with a staff member, held for them anywhere. */
  listLiveHolds(
    companyId: string,
    calendarId: string,
    staffUserId: string | null,
    range: { from: Date; to: Date },
    now: Date,
  ): Promise<HoldRecord[]>;

  /** Returns null when the appointment does not belong to companyId. */
  insertReminder(companyId: string, input: NewReminder, now: Date): Promise<ReminderRecord | null>;
  listReminders(companyId: string, appointmentId: string): Promise<ReminderRecord[]>;
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** Catalogue and staff rows for the in-memory storage (#630). Tests seed them; nothing else writes them. */
export interface MemoryBookingSeed {
  services?: CatalogueService[];
  staff?: Array<{ companyId: string; userId: string }>;
  /** Optional lock-time clock for deterministic storage tests. Defaults to the supplied request time. */
  now?: () => Date;
}

/**
 * In-memory implementation. Each method body is synchronous after its first await point (there is none),
 * so the check-and-write in insertAppointment and transitionAppointment is atomic on the JS event loop.
 */
export function createMemoryBookingStorage(seed: MemoryBookingSeed = {}): BookingStorage {
  const services = (seed.services ?? []).map((row) => copy(row));
  const staff = new Set((seed.staff ?? []).map((row) => `${row.companyId}\u0000${row.userId}`));
  // Outer key is companyId. Every lookup starts there.
  const calendars = new Map<string, Map<string, CalendarRecord>>();
  const appointments = new Map<string, Map<string, AppointmentRecord>>();
  const reminders = new Map<string, Map<string, ReminderRecord>>();
  // Staff hours are keyed by staff user id, time off by its own id, both inside the company bucket.
  const staffHours = new Map<string, Map<string, StaffHoursRecord>>();
  const timeOff = new Map<string, Map<string, TimeOffRecord>>();
  const holds = new Map<string, Map<string, HoldRecord>>();
  const holdIsLive = (h: HoldRecord, now: Date) => h.releasedAt === null && h.expiresAt.getTime() > now.getTime();
  const requests = new Map<string, Map<string, StoredBookingRequest>>();
  const requestKey = (operation: string, actor: string, key: string) => `${operation}\u0000${actor}\u0000${key}`;
  /** True when the entry is new. Check before any change, so a duplicate leaves nothing half done. */
  const requestIsNew = (scope: string, entry: BookingRequestEntry | null | undefined): boolean =>
    !entry || !readBucket(requests, scope).has(requestKey(entry.operation, entry.actor, entry.key));
  const recordRequest = (scope: string, entry: BookingRequestEntry | null | undefined, appointmentId: string) => {
    if (!entry) return;
    bucket(requests, scope).set(requestKey(entry.operation, entry.actor, entry.key), {
      requestHash: entry.hash,
      appointmentId,
    });
  };

  const bucket = <T>(store: Map<string, Map<string, T>>, companyId: string): Map<string, T> => {
    let rows = store.get(companyId);
    if (!rows) {
      rows = new Map<string, T>();
      store.set(companyId, rows);
    }
    return rows;
  };
  const readBucket = <T>(store: Map<string, Map<string, T>>, companyId: string): Map<string, T> =>
    store.get(companyId) ?? new Map<string, T>();

  /** A new appointment row from its input, version 1 and not cancelled. */
  const newRecord = (scope: string, input: NewAppointment, now: Date): AppointmentRecord => {
    return {
      id: randomUUID(),
      companyId: scope,
      calendarId: input.calendarId,
      conversationId: input.conversationId,
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status,
      statusReason: null,
      metadata: input.metadata,
      version: 1,
      cancelledBy: null,
      cancelledAt: null,
      staffUserId: input.staffUserId ?? null,
      priceCents: input.priceCents ?? null,
      currency: input.currency ?? null,
      serviceId: input.serviceId ?? null,
      serviceVersion: input.serviceVersion ?? null,
      seriesId: input.seriesId ?? null,
      seriesIndex: input.seriesIndex ?? null,
      createdAt: now,
      updatedAt: now,
    };
  };

  /**
   * Calendar conflict, or (with a staff member) a conflict for that person on any calendar of the company, or with
   * their time off.
   */
  const conflictsWithConfirmed = (
    companyId: string,
    guard: OverlapGuard,
    excludeId: string | null,
    now: Date,
    staffUserId: string | null = guard.staffUserId ?? null,
  ): boolean =>
    // Live holds (#630) block like a booking, except the hold this write is turning into one.
    [...readBucket(holds, companyId).values()].some(
      (h) =>
        h.id !== guard.holdId &&
        holdIsLive(h, now) &&
        (h.calendarId === guard.calendarId || (staffUserId !== null && h.staffUserId === staffUserId)) &&
        intervalsConflict(h.startsAt, h.endsAt, guard.startsAt, guard.endsAt, guard.bufferMs),
    ) ||
    [...readBucket(appointments, companyId).values()].some(
      (a) =>
        a.id !== excludeId &&
        a.status === "confirmed" &&
        (a.calendarId === guard.calendarId || (staffUserId !== null && a.staffUserId === staffUserId)) &&
        intervalsConflict(a.startsAt, a.endsAt, guard.startsAt, guard.endsAt, guard.bufferMs),
    ) ||
    (staffUserId !== null &&
      [...readBucket(timeOff, companyId).values()].some(
        (off) =>
          off.staffUserId === staffUserId &&
          intervalsConflict(off.startsAt, off.endsAt, guard.startsAt, guard.endsAt, guard.bufferMs),
      ));

  return {
    async insertCalendar(companyId, input, now) {
      const scope = requireCompanyId(companyId);
      const record: CalendarRecord = {
        id: randomUUID(),
        companyId: scope,
        name: input.name,
        timezone: input.timezone,
        availability: input.availability,
        bufferMinutes: input.bufferMinutes,
        minNoticeMinutes: input.minNoticeMinutes,
        slotIntervalMinutes: input.slotIntervalMinutes,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      bucket(calendars, scope).set(record.id, record);
      return copy(record);
    },

    async updateCalendar(companyId, id, input, expectedVersion, now) {
      const row = readBucket(calendars, requireCompanyId(companyId)).get(id);
      if (!row) return { ok: false, reason: "not_found" };
      if (row.version !== expectedVersion) return { ok: false, reason: "stale" };
      row.name = input.name;
      row.timezone = input.timezone;
      row.availability = input.availability;
      row.bufferMinutes = input.bufferMinutes;
      row.minNoticeMinutes = input.minNoticeMinutes;
      row.slotIntervalMinutes = input.slotIntervalMinutes;
      row.version += 1;
      row.updatedAt = now;
      return { ok: true, calendar: copy(row) };
    },

    async findCalendar(companyId, id) {
      const row = readBucket(calendars, requireCompanyId(companyId)).get(id);
      return row ? copy(row) : null;
    },

    async listCalendars(companyId) {
      return [...readBucket(calendars, requireCompanyId(companyId)).values()].map(copy);
    },

    async insertSeries(companyId, inputs, guards, now, request) {
      const scope = requireCompanyId(companyId);
      if (inputs.length === 0 || inputs.length !== guards.length || guards.some((guard, i) => guard.holdId || guard.calendarId !== inputs[i]?.calendarId ||
        (guard.staffUserId ?? null) !== (inputs[i]?.staffUserId ?? null) || guard.startsAt.getTime() !== inputs[i]?.startsAt.getTime() ||
        guard.endsAt.getTime() !== inputs[i]?.endsAt.getTime()) || inputs.some((input) => input.calendarId !== inputs[0].calendarId || input.staffUserId !== inputs[0].staffUserId)) {
        throw new Error("insertSeries requires one calendar/staff and one guard per visit without hold override");
      }
      if (inputs.some((input) => !readBucket(calendars, scope).has(input.calendarId))) {
        return { ok: false, reason: "calendar_not_found" };
      }
      if (!requestIsNew(scope, request)) return { ok: false, reason: "duplicate_request" };
      const positions = guards.flatMap((guard, i) => (conflictsWithConfirmed(scope, guard, null, now) ? [i] : []));
      if (positions.length > 0) return { ok: false, reason: "overlap", positions };
      const records = inputs.map((input) => newRecord(scope, input, now));
      for (const record of records) bucket(appointments, scope).set(record.id, record);
      recordRequest(scope, request, records[0].id);
      return { ok: true, records: records.map(copy) };
    },

    async listSeries(companyId, seriesId) {
      return [...readBucket(appointments, requireCompanyId(companyId)).values()]
        .filter((a) => a.seriesId === seriesId)
        .sort((a, b) => (a.seriesIndex ?? 0) - (b.seriesIndex ?? 0))
        .map(copy);
    },

    async insertAppointment(companyId, input, guard, now, request) {
      const scope = requireCompanyId(companyId);
      const calendar = readBucket(calendars, scope).get(input.calendarId);
      if (!calendar) {
        return { ok: false, reason: "calendar_not_found" };
      }
      if (!requestIsNew(scope, request)) return { ok: false, reason: "duplicate_request" };
      const holdAt = guard?.holdId ? seed.now?.() ?? now : now;
      const held = guard?.holdId ? readBucket(holds, scope).get(guard.holdId) : undefined;
      if (
        guard?.holdId &&
        (!held ||
          !holdIsLive(held, holdAt) ||
          held.calendarId !== input.calendarId ||
          held.staffUserId !== (input.staffUserId ?? null) ||
          held.startsAt.getTime() !== input.startsAt.getTime() ||
          held.endsAt.getTime() !== input.endsAt.getTime())
      ) {
        return { ok: false, reason: "hold_invalid" };
      }
      if (held && !reservationEligible(calendar, input.staffUserId ? readBucket(staffHours, scope).get(input.staffUserId) ?? null : null, input.startsAt, input.endsAt, holdAt)) {
        return { ok: false, reason: "overlap" };
      }
      const currentGuard = held && guard ? { ...guard, bufferMs: calendar.bufferMinutes * 60_000 } : guard;
      if (currentGuard && conflictsWithConfirmed(scope, currentGuard, null, holdAt)) {
        return { ok: false, reason: "overlap" };
      }
      if (held) held.releasedAt = holdAt;
      const record = newRecord(scope, input, now);
      bucket(appointments, scope).set(record.id, record);
      recordRequest(scope, request, record.id);
      return { ok: true, record: copy(record) };
    },

    async findBookingRequest(companyId, operation, actor, key) {
      const row = readBucket(requests, requireCompanyId(companyId)).get(requestKey(operation, actor, key));
      return row ? copy(row) : null;
    },

    async findAppointment(companyId, id) {
      const row = readBucket(appointments, requireCompanyId(companyId)).get(id);
      return row ? copy(row) : null;
    },

    async listAppointments(companyId, calendarId, range) {
      return [...readBucket(appointments, requireCompanyId(companyId)).values()]
        .filter(
          (a) =>
            a.calendarId === calendarId &&
            a.startsAt.getTime() < range.to.getTime() &&
            a.endsAt.getTime() > range.from.getTime(),
        )
        .map(copy);
    },

    async transitionAppointment(companyId, id, change, now) {
      const scope = requireCompanyId(companyId);
      const row = readBucket(appointments, scope).get(id);
      if (!row) return { ok: false, reason: "not_found" };
      if (!requestIsNew(scope, change.request)) return { ok: false, reason: "duplicate_request" };
      if (row.status !== change.from) return { ok: false, reason: "stale_status" };
      if (change.expectedVersion != null && row.version !== change.expectedVersion) {
        return { ok: false, reason: "stale_status" };
      }
      if (change.to === "confirmed" && change.guard && conflictsWithConfirmed(scope, change.guard, id, now, row.staffUserId)) {
        return { ok: false, reason: "overlap" };
      }
      row.status = change.to;
      row.statusReason = change.reason;
      row.version += 1;
      row.cancelledBy = change.to === "cancelled" ? (change.cancelledBy ?? null) : null;
      row.cancelledAt = change.to === "cancelled" ? now : null;
      row.updatedAt = now;
      recordRequest(scope, change.request, row.id);
      return { ok: true, record: copy(row) };
    },

    async rescheduleAppointment(companyId, id, change, now) {
      const scope = requireCompanyId(companyId);
      const row = readBucket(appointments, scope).get(id);
      if (!row) return { ok: false, reason: "not_found" };
      if (!requestIsNew(scope, change.request)) return { ok: false, reason: "duplicate_request" };
      if (row.status !== "confirmed" || row.startsAt.getTime() !== change.expectedStartsAt.getTime()) {
        return { ok: false, reason: "stale" };
      }
      if (change.expectedVersion != null && row.version !== change.expectedVersion) return { ok: false, reason: "stale" };
      if (conflictsWithConfirmed(scope, change.guard, id, now, row.staffUserId)) return { ok: false, reason: "overlap" };
      row.startsAt = new Date(change.startsAt.getTime());
      row.endsAt = new Date(change.endsAt.getTime());
      row.version += 1;
      row.updatedAt = now;
      recordRequest(scope, change.request, row.id);
      return { ok: true, record: copy(row) };
    },

    async listStaffAppointments(companyId, staffUserId, range) {
      return [...readBucket(appointments, requireCompanyId(companyId)).values()]
        .filter(
          (a) =>
            a.staffUserId === staffUserId &&
            a.status === "confirmed" &&
            a.startsAt.getTime() < range.to.getTime() &&
            a.endsAt.getTime() > range.from.getTime(),
        )
        .map(copy);
    },

    async findService(companyId, serviceId) {
      const scope = requireCompanyId(companyId);
      const row = services.find((service) => service.companyId === scope && service.id === serviceId);
      // Seeds written before services had a version count as version 1.
      return row ? { ...copy(row), version: row.version ?? 1 } : null;
    },

    async isActiveStaff(companyId, userId) {
      return staff.has(`${requireCompanyId(companyId)}\u0000${userId}`);
    },

    async findStaffHours(companyId, staffUserId) {
      const row = readBucket(staffHours, requireCompanyId(companyId)).get(staffUserId);
      return row ? copy(row) : null;
    },

    async saveStaffHours(companyId, staffUserId, input, expectedVersion, now) {
      const scope = requireCompanyId(companyId);
      const rows = bucket(staffHours, scope);
      const current = rows.get(staffUserId);
      if (expectedVersion !== undefined && current?.version !== expectedVersion) {
        return { ok: false, reason: "version_conflict" };
      }
      const record: StaffHoursRecord = {
        companyId: scope,
        staffUserId,
        timezone: input.timezone,
        availability: copy(input.availability),
        version: (current?.version ?? 0) + 1,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      };
      rows.set(staffUserId, record);
      return { ok: true, record: copy(record) };
    },

    async deleteStaffHours(companyId, staffUserId) {
      return readBucket(staffHours, requireCompanyId(companyId)).delete(staffUserId);
    },

    async listTimeOff(companyId, staffUserId, range) {
      return [...readBucket(timeOff, requireCompanyId(companyId)).values()]
        .filter(
          (off) =>
            off.staffUserId === staffUserId &&
            off.startsAt.getTime() < range.to.getTime() &&
            off.endsAt.getTime() > range.from.getTime(),
        )
        .sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())
        .map(copy);
    },

    async insertTimeOff(companyId, input, now) {
      const scope = requireCompanyId(companyId);
      const record: TimeOffRecord = {
        id: randomUUID(),
        companyId: scope,
        staffUserId: input.staffUserId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        reason: input.reason,
        createdAt: now,
      };
      bucket(timeOff, scope).set(record.id, record);
      return copy(record);
    },

    async deleteTimeOff(companyId, staffUserId, id) {
      const rows = readBucket(timeOff, requireCompanyId(companyId));
      if (rows.get(id)?.staffUserId !== staffUserId) return false;
      return rows.delete(id);
    },

    async insertHold(companyId, input, now) {
      const scope = requireCompanyId(companyId);
      const calendar = readBucket(calendars, scope).get(input.calendarId);
      if (!calendar) return { ok: false, reason: "calendar_not_found" };
      const guard: OverlapGuard = {
        calendarId: input.calendarId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        bufferMs: calendar.bufferMinutes * 60_000,
        staffUserId: input.staffUserId,
      };
      const holdAt = seed.now?.() ?? now;
      if (!reservationEligible(calendar, input.staffUserId ? readBucket(staffHours, scope).get(input.staffUserId) ?? null : null, input.startsAt, input.endsAt, holdAt)) return { ok: false, reason: "overlap" };
      if ([...readBucket(holds, scope).values()].filter(h => holdIsLive(h, holdAt)).length >= MAX_COMPANY_LIVE_HOLDS) {
        return { ok: false, reason: "hold_capacity" };
      }
      if (conflictsWithConfirmed(scope, guard, null, holdAt)) return { ok: false, reason: "overlap" };
      const ttlMs = input.expiresAt.getTime() - now.getTime();
      const hold: HoldRecord = { id: randomUUID(), companyId: scope, ...input, expiresAt: new Date(holdAt.getTime() + ttlMs), releasedAt: null, createdAt: holdAt };
      bucket(holds, scope).set(hold.id, hold);
      return { ok: true, hold: copy(hold) };
    },

    async findHold(companyId, id) {
      const row = readBucket(holds, requireCompanyId(companyId)).get(id);
      return row ? copy(row) : null;
    },

    async releaseHold(companyId, id, now) {
      const row = readBucket(holds, requireCompanyId(companyId)).get(id);
      if (!row || !holdIsLive(row, now)) return false;
      row.releasedAt = now;
      return true;
    },

    async listLiveHolds(companyId, calendarId, staffUserId, range, now) {
      return [...readBucket(holds, requireCompanyId(companyId)).values()]
        .filter(
          (h) =>
            holdIsLive(h, now) &&
            (h.calendarId === calendarId || (staffUserId !== null && h.staffUserId === staffUserId)) &&
            h.startsAt.getTime() < range.to.getTime() &&
            h.endsAt.getTime() > range.from.getTime(),
        )
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
        .map(copy);
    },

    async insertReminder(companyId, input, now) {
      const scope = requireCompanyId(companyId);
      if (!readBucket(appointments, scope).has(input.appointmentId)) return null;
      const record: ReminderRecord = {
        id: randomUUID(),
        companyId: scope,
        appointmentId: input.appointmentId,
        channel: input.channel,
        sendAt: input.sendAt,
        status: "queued",
        createdAt: now,
      };
      bucket(reminders, scope).set(record.id, record);
      return copy(record);
    },

    async listReminders(companyId, appointmentId) {
      return [...readBucket(reminders, requireCompanyId(companyId)).values()]
        .filter((r) => r.appointmentId === appointmentId)
        .map(copy);
    },
  };
}
