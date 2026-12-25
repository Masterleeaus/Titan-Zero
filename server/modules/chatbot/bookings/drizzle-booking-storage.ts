/**
 * Drizzle implementation of the bookings storage contract (BookingStorage in booking-storage.ts), plus the settings
 * store and calendar numbering that the HTTP adapter needs.
 *
 * Rules that hold for every method:
 *  - The company id is the first argument and goes through requireCompanyId() before anything else (403 if bad).
 *  - Every query carries company_id. The query builders below are exported so the tests can render them to SQL.
 *  - Double booking: a booking is checked and written inside one transaction, after the calendar row is locked
 *    (SELECT ... FOR UPDATE). The EXCLUDE constraint in the migration is the last line of defence (see db/bookings.ts).
 *  - The Calendly token is encrypted before it reaches a query (bookings/secret-box.ts). A missing key throws
 *    before any query is built. The token is stored as one versioned string in the ciphertext column; older rows
 *    with the three-column layout still read.
 *
 * Not wired to a database. Nothing in this file runs a migration. The tests render SQL only.
 */
import { and, asc, eq, getTableColumns, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { requireCompanyId } from "../chatbot-scope.ts";
import { reservationEligible } from "./availability.ts";
import {
  chatbotAppointments as appointments,
  chatbotBookingCalendars as calendars,
  chatbotBookingReminders as reminders,
  chatbotBookingRequests as bookingRequests,
  chatbotBookingSettings as settings,
  chatbotBookingStaffHours as staffHours,
  chatbotBookingStaffTimeOff as staffTimeOff,
  chatbotBookingHolds as holds,
} from "../db/bookings.ts";
import type {
  HoldRecord,
  NewHold,
  AppointmentRecord,
  AppointmentStatus,
  CalendarRecord,
  CancelActor,
  CatalogueService,
  NewAppointment,
  NewCalendar,
  NewReminder,
  NewStaffHours,
  NewTimeOff,
  ReminderRecord,
  StaffHoursRecord,
  TimeOffRecord,
  WeeklyAvailability,
} from "./types.ts";
import type { IdempotentOperation } from "./idempotency.ts";
import {
  MAX_COMPANY_LIVE_HOLDS,
  type BookingRequestEntry,
  type BookingStorage,
  type InsertAppointmentResult,
  type InsertHoldResult,
  type InsertSeriesResult,
  type RescheduleChange,
  type SaveStaffHoursResult,
  type RescheduleResult,
  type TransitionChange,
  type TransitionResult,
} from "./booking-storage.ts";
import {
  createSecretBox,
  openCalendlyTokenColumns,
  sealCalendlyTokenColumns,
  type SecretBox,
} from "./secret-box.ts";

const MINUTE_MS = 60_000;

export interface BookingSettings {
  hasCalendlyToken: boolean;
  bookingAssistantConditions: string[];
}

export interface BookingSettingsPatch {
  /** A string stores (encrypts) the token. null clears it. Undefined leaves it unchanged. */
  calendlyAccessToken?: string | null;
  bookingAssistantConditions?: string[];
}

/** Company settings. The token itself is only returned by readCalendlyToken, which the HTTP layer never calls. */
export interface BookingSettingsStore {
  getSettings(companyId: string): Promise<BookingSettings>;
  saveSettings(companyId: string, patch: BookingSettingsPatch): Promise<BookingSettings>;
  readCalendlyToken(companyId: string): Promise<string | null>;
}

/** Maps the UUID calendar id to the numeric id the HTTP contract uses, and back. Both are scoped to the company. */
export interface CalendarNumbering {
  calendarNumberOf(companyId: string, calendarId: string): Promise<number | null>;
  calendarIdForNumber(companyId: string, calendarNumber: number): Promise<string | null>;
}

export type DrizzleBookingStorage = BookingStorage & BookingSettingsStore & CalendarNumbering;

type BookingDb = NodePgDatabase<Record<string, unknown>>;
type BookingTx = Parameters<Parameters<BookingDb["transaction"]>[0]>[0];
type Executor = BookingDb | BookingTx;

export interface DrizzleBookingStorageOptions {
  db: Executor;
  /** Only for a caller holding the outer transaction through the booking write. */
  lockCatalogueForTransaction?: boolean;
  /** Defaults to a box that reads CHATBOT_SECRET_KEY from process.env on first use. Tests pass their own. */
  secretBox?: SecretBox;
  now?: () => Date;
}

export type CalendarInsertInput = NewCalendar;

/**
 * Sealed token columns, or null for "clear the token". Undefined means "leave the token unchanged".
 * The current form sets the iv and tag columns to null and puts the versioned string in the ciphertext column.
 */
interface TokenColumns {
  calendlyTokenIv: string | null;
  calendlyTokenTag: string | null;
  calendlyTokenCiphertext: string | null;
}

/**
 * Query builders. Each one takes an executor (the db or a transaction) and returns an unexecuted Drizzle query.
 * The storage runs them; the tests render them.
 */
export const bookingQueries = {
  calendarById(db: Executor, companyId: string, id: string) {
    return db
      .select()
      .from(calendars)
      .where(and(eq(calendars.companyId, companyId), eq(calendars.id, id)))
      .limit(1);
  },

  calendars(db: Executor, companyId: string) {
    return db.select().from(calendars).where(eq(calendars.companyId, companyId));
  },

  calendarNumberById(db: Executor, companyId: string, id: string) {
    return db
      .select({ calendarNumber: calendars.calendarNumber })
      .from(calendars)
      .where(and(eq(calendars.companyId, companyId), eq(calendars.id, id)))
      .limit(1);
  },

  calendarIdByNumber(db: Executor, companyId: string, calendarNumber: number) {
    return db
      .select({ id: calendars.id })
      .from(calendars)
      .where(and(eq(calendars.companyId, companyId), eq(calendars.calendarNumber, calendarNumber)))
      .limit(1);
  },

  /** Row lock on the calendar. Run it first, inside a transaction, before any overlap check on that calendar. */
  lockCalendar(db: Executor, companyId: string, id: string) {
    return db
      .select()
      .from(calendars)
      .where(and(eq(calendars.companyId, companyId), eq(calendars.id, id)))
      .limit(1)
      .for("update");
  },

  /** Serialize initial-calendar provisioning against normal calendar creation. */
  lockCalendarCreation(db: Executor, companyId: string) {
    return db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chatbot_booking_calendar_creation:${companyId}`}, 0))`);
  },

  firstCalendars(db: Executor, companyId: string) {
    return db.select().from(calendars).where(eq(calendars.companyId, companyId))
      .orderBy(asc(calendars.calendarNumber)).limit(2);
  },

  insertCalendar(db: Executor, companyId: string, input: CalendarInsertInput, now: Date) {
    return db
      .insert(calendars)
      .values({
        companyId,
        name: input.name,
        timezone: input.timezone,
        availability: input.availability as Record<string, { enabled: boolean; start: string; end: string }> | null,
        bufferMinutes: input.bufferMinutes,
        minNoticeMinutes: input.minNoticeMinutes,
        slotIntervalMinutes: input.slotIntervalMinutes,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
  },

  /** Compare-and-set on the calendar version (#630). Returns no row when it is missing or the version moved on. */
  updateCalendarAtVersion(
    db: Executor,
    companyId: string,
    id: string,
    input: CalendarInsertInput,
    expectedVersion: number,
    now: Date,
  ) {
    return db
      .update(calendars)
      .set({
        name: input.name,
        timezone: input.timezone,
        availability: input.availability as Record<string, { enabled: boolean; start: string; end: string }> | null,
        bufferMinutes: input.bufferMinutes,
        minNoticeMinutes: input.minNoticeMinutes,
        slotIntervalMinutes: input.slotIntervalMinutes,
        version: sql`${calendars.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(calendars.companyId, companyId), eq(calendars.id, id), eq(calendars.version, expectedVersion)))
      .returning();
  },

  /**
   * Confirmed appointments on one calendar that conflict with [startsAt, endsAt), with the buffer applied on both
   * sides. Same rule as intervalsConflict(): existing.start < new.end + buffer AND new.start < existing.end + buffer.
   */
  conflicts(
    db: Executor,
    companyId: string,
    calendarId: string,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    excludeId: string | null,
  ) {
    return db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.calendarId, calendarId),
          eq(appointments.status, "confirmed"),
          lt(appointments.startsAt, new Date(endsAt.getTime() + bufferMs)),
          gt(appointments.endsAt, new Date(startsAt.getTime() - bufferMs)),
          excludeId === null ? undefined : ne(appointments.id, excludeId),
        ),
      )
      .limit(1);
  },

  /**
   * Confirmed appointments with this staff member on any calendar of the company that conflict with [startsAt,
   * endsAt), with the same two-sided buffer (#630). Run after lockStaff().
   */
  staffConflicts(
    db: Executor,
    companyId: string,
    staffUserId: string,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    excludeId: string | null,
  ) {
    return db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.staffUserId, staffUserId),
          eq(appointments.status, "confirmed"),
          lt(appointments.startsAt, new Date(endsAt.getTime() + bufferMs)),
          gt(appointments.endsAt, new Date(startsAt.getTime() - bufferMs)),
          excludeId === null ? undefined : ne(appointments.id, excludeId),
        ),
      )
      .limit(1);
  },

  /**
   * Transaction lock for one staff member in one company (#630). Taken after the calendar lock, so two bookings
   * for the same person on different calendars run one at a time. Always calendar first, then staff.
   */
  lockStaff(db: Executor, companyId: string, staffUserId: string) {
    return db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`chatbot_booking_staff:${companyId}:${staffUserId}`}, 0))`,
    );
  },

  /** The staff member's own weekly hours (migration 0055), or nothing (#630). */
  staffHoursRow(db: Executor, companyId: string, staffUserId: string) {
    return db
      .select()
      .from(staffHours)
      .where(and(eq(staffHours.companyId, companyId), eq(staffHours.staffUserId, staffUserId)))
      .limit(1);
  },

  /** HTTP settings projection of SQL-owned lifetime token (0063). A write
   * locks the row as well as taking the shared staff advisory lock. */
  staffHoursSettingsRow(db: Executor, companyId: string, staffUserId: string, lock = false) {
    const query = db.select({ ...getTableColumns(staffHours), generation: sql<string>`generation::text` })
      .from(staffHours)
      .where(and(eq(staffHours.companyId, companyId), eq(staffHours.staffUserId, staffUserId)))
      .limit(1);
    return lock ? query.for("update") : query;
  },

  /** A null expected revision means create only, never update a competing row. */
  insertStaffHoursIfAbsent(db: Executor, companyId: string, staffUserId: string, input: NewStaffHours, now: Date) {
    const availability = input.availability as Record<string, { enabled: boolean; start: string; end: string }>;
    return db.insert(staffHours)
      .values({ companyId, staffUserId, timezone: input.timezone, availability, version: 1, createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: [staffHours.companyId, staffHours.staffUserId] })
      .returning({ ...getTableColumns(staffHours), generation: sql<string>`generation::text` });
  },

  /** Writes the hours whatever is stored, raising the version (#630). */
  upsertStaffHours(db: Executor, companyId: string, staffUserId: string, input: NewStaffHours, now: Date) {
    const availability = input.availability as Record<string, { enabled: boolean; start: string; end: string }>;
    return db
      .insert(staffHours)
      .values({ companyId, staffUserId, timezone: input.timezone, availability, version: 1, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [staffHours.companyId, staffHours.staffUserId],
        set: { timezone: input.timezone, availability, version: sql`${staffHours.version} + 1`, updatedAt: now },
      })
      .returning();
  },

  /** Writes the hours only while the stored row still has expectedVersion (#630). */
  updateStaffHoursAtVersion(
    db: Executor,
    companyId: string,
    staffUserId: string,
    input: NewStaffHours,
    expectedVersion: number,
    now: Date,
  ) {
    const availability = input.availability as Record<string, { enabled: boolean; start: string; end: string }>;
    return db
      .update(staffHours)
      .set({ timezone: input.timezone, availability, version: sql`${staffHours.version} + 1`, updatedAt: now })
      .where(
        and(
          eq(staffHours.companyId, companyId),
          eq(staffHours.staffUserId, staffUserId),
          eq(staffHours.version, expectedVersion),
        ),
      )
      .returning();
  },

  deleteStaffHours(db: Executor, companyId: string, staffUserId: string) {
    return db
      .delete(staffHours)
      .where(and(eq(staffHours.companyId, companyId), eq(staffHours.staffUserId, staffUserId)))
      .returning({ staffUserId: staffHours.staffUserId });
  },

  /** One staff member's time off overlapping [from, to), earliest first (#630). */
  timeOffInRange(db: Executor, companyId: string, staffUserId: string, range: { from: Date; to: Date }) {
    return db
      .select()
      .from(staffTimeOff)
      .where(
        and(
          eq(staffTimeOff.companyId, companyId),
          eq(staffTimeOff.staffUserId, staffUserId),
          lt(staffTimeOff.startsAt, range.to),
          gt(staffTimeOff.endsAt, range.from),
        ),
      )
      .orderBy(asc(staffTimeOff.startsAt));
  },

  /** Time off that conflicts with [startsAt, endsAt) under the buffer, same rule as staffConflicts (#630). */
  timeOffConflicts(db: Executor, companyId: string, staffUserId: string, startsAt: Date, endsAt: Date, bufferMs: number) {
    return db
      .select({ id: staffTimeOff.id })
      .from(staffTimeOff)
      .where(
        and(
          eq(staffTimeOff.companyId, companyId),
          eq(staffTimeOff.staffUserId, staffUserId),
          lt(staffTimeOff.startsAt, new Date(endsAt.getTime() + bufferMs)),
          gt(staffTimeOff.endsAt, new Date(startsAt.getTime() - bufferMs)),
        ),
      )
      .limit(1);
  },

  /**
   * Live holds (#630) on this calendar or, with a staff member, held for them anywhere, that conflict with
   * [startsAt, endsAt) under the buffer. exceptHoldId is the hold being turned into a booking.
   */
  holdConflicts(
    db: Executor,
    companyId: string,
    calendarId: string,
    staffUserId: string | null,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    now: Date,
    exceptHoldId: string | null,
  ) {
    const owner = staffUserId
      ? or(eq(holds.calendarId, calendarId), eq(holds.staffUserId, staffUserId))
      : eq(holds.calendarId, calendarId);
    return db
      .select({ id: holds.id })
      .from(holds)
      .where(
        and(
          eq(holds.companyId, companyId),
          owner,
          isNull(holds.releasedAt),
          gt(holds.expiresAt, now),
          lt(holds.startsAt, new Date(endsAt.getTime() + bufferMs)),
          gt(holds.endsAt, new Date(startsAt.getTime() - bufferMs)),
          exceptHoldId ? ne(holds.id, exceptHoldId) : undefined,
        ),
      )
      .limit(1);
  },

  /** Only hold creation takes this lock; order is company hold lock, calendar, then staff. */
  lockCompanyHolds(db: Executor, companyId: string) {
    return db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chatbot_booking_hold:${companyId}`}, 0))`);
  },

  companyLiveHoldIds(db: Executor, companyId: string, now: Date) {
    return db.select({ id: holds.id }).from(holds)
      .where(and(eq(holds.companyId, companyId), isNull(holds.releasedAt), gt(holds.expiresAt, now)))
      .limit(MAX_COMPANY_LIVE_HOLDS);
  },

  /** Live holds overlapping [from, to) on this calendar or held for this staff member (#630), earliest first. */
  liveHoldsInRange(
    db: Executor,
    companyId: string,
    calendarId: string,
    staffUserId: string | null,
    range: { from: Date; to: Date },
    now: Date,
  ) {
    const owner = staffUserId
      ? or(eq(holds.calendarId, calendarId), eq(holds.staffUserId, staffUserId))
      : eq(holds.calendarId, calendarId);
    return db
      .select()
      .from(holds)
      .where(
        and(
          eq(holds.companyId, companyId),
          owner,
          isNull(holds.releasedAt),
          gt(holds.expiresAt, now),
          lt(holds.startsAt, range.to),
          gt(holds.endsAt, range.from),
        ),
      )
      .orderBy(asc(holds.startsAt));
  },

  holdById(db: Executor, companyId: string, id: string, lock = false) {
    const query = db.select().from(holds).where(and(eq(holds.companyId, companyId), eq(holds.id, id))).limit(1);
    return lock ? query.for("update") : query;
  },

  insertHold(db: Executor, companyId: string, input: NewHold, now: Date) {
    return db
      .insert(holds)
      .values({
        companyId,
        calendarId: input.calendarId,
        staffUserId: input.staffUserId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        expiresAt: input.expiresAt,
        createdAt: now,
      })
      .returning();
  },

  /** Releases a live hold. No row when it is missing, already released or already expired. */
  releaseHold(db: Executor, companyId: string, id: string, now: Date) {
    return db
      .update(holds)
      .set({ releasedAt: now })
      .where(and(eq(holds.companyId, companyId), eq(holds.id, id), isNull(holds.releasedAt), gt(holds.expiresAt, now)))
      .returning({ id: holds.id });
  },

  insertTimeOff(db: Executor, companyId: string, input: NewTimeOff, now: Date) {
    return db
      .insert(staffTimeOff)
      .values({
        companyId,
        staffUserId: input.staffUserId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        reason: input.reason,
        createdAt: now,
      })
      .returning();
  },

  deleteTimeOff(db: Executor, companyId: string, staffUserId: string, id: string) {
    return db
      .delete(staffTimeOff)
      .where(and(eq(staffTimeOff.companyId, companyId), eq(staffTimeOff.staffUserId, staffUserId), eq(staffTimeOff.id, id)))
      .returning({ id: staffTimeOff.id });
  },

  /** One business_services row (migration 0046) for this company, or nothing (#630). */
  serviceById(db: Executor, companyId: string, serviceId: string, lock = false) {
    return db.execute(
      sql`select id::text as id, company_id::text as company_id, pricing_mode, rate_cents, currency, duration_minutes, active, version
          from business_services where company_id = ${companyId}::uuid and id = ${serviceId}::uuid limit 1 ${lock ? sql`for share` : sql``}`,
    );
  },

  /**
   * Scopes the transaction to the company when nothing has scoped it yet (#630). Inside withTenant() the setting is
   * already there and stays as it is; a different company then makes the staff check answer false.
   */
  scopeIfUnset(db: Executor, companyId: string) {
    return db.execute(
      sql`select set_config('app.company_id', ${companyId}, true) where coalesce(current_setting('app.company_id', true), '') = ''`,
    );
  },

  /** Same-company, active, undeleted staff (#630). Uses the SECURITY DEFINER check from migration 0052. */
  staffIsActive(db: Executor, companyId: string, userId: string) {
    return db.execute(sql`select public.chatbot_booking_staff_is_active(${companyId}::uuid, ${userId}) as active`);
  },

  /** Confirmed bookings of one staff member on any calendar, overlapping [from, to) (#630). */
  staffAppointmentsInRange(db: Executor, companyId: string, staffUserId: string, range: { from: Date; to: Date }) {
    return db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.staffUserId, staffUserId),
          eq(appointments.status, "confirmed"),
          lt(appointments.startsAt, range.to),
          gt(appointments.endsAt, range.from),
        ),
      );
  },

  /** Any status, overlapping [from, to). Matches the in-memory listAppointments. */
  listAppointmentsInRange(db: Executor, companyId: string, calendarId: string, range: { from: Date; to: Date }) {
    return db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.calendarId, calendarId),
          lt(appointments.startsAt, range.to),
          gt(appointments.endsAt, range.from),
        ),
      );
  },

  /** The visits of one repeating booking, in visit order (#706). */
  seriesAppointments(db: Executor, companyId: string, seriesId: string) {
    return db
      .select()
      .from(appointments)
      .where(and(eq(appointments.companyId, companyId), eq(appointments.seriesId, seriesId)))
      .orderBy(asc(appointments.seriesIndex));
  },

  appointmentById(db: Executor, companyId: string, id: string) {
    return db
      .select()
      .from(appointments)
      .where(and(eq(appointments.companyId, companyId), eq(appointments.id, id)))
      .limit(1);
  },

  insertAppointment(db: Executor, companyId: string, input: NewAppointment, bufferMs: number, now: Date) {
    const blockedEnd = new Date(input.endsAt.getTime() + bufferMs);
    return db
      .insert(appointments)
      .values({
        companyId,
        calendarId: input.calendarId,
        conversationId: input.conversationId,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        // ISO strings, not Date objects: raw SQL params bypass drizzle's column mapping, and pg would serialise a Date in local time.
        blockedRange: sql`tstzrange(${input.startsAt.toISOString()}, ${blockedEnd.toISOString()}, '[)')`,
        status: input.status,
        statusReason: null,
        metadata: input.metadata,
        staffUserId: input.staffUserId ?? null,
        priceCents: input.priceCents ?? null,
        currency: input.currency ?? null,
        serviceId: input.serviceId ?? null,
        serviceVersion: input.serviceVersion ?? null,
        seriesId: input.seriesId ?? null,
        seriesIndex: input.seriesIndex ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
  },

  /**
   * Compare-and-set on the current status (and the version, when given), so a stale write matches no row. The
   * version goes up by one. A cancel records who cancelled and when; any other move clears them (#630).
   */
  updateAppointmentStatus(
    db: Executor,
    companyId: string,
    id: string,
    change: {
      from: AppointmentStatus;
      to: AppointmentStatus;
      reason: string | null;
      expectedVersion?: number | null;
      cancelledBy?: CancelActor | null;
    },
    now: Date,
  ) {
    const cancelling = change.to === "cancelled";
    return db
      .update(appointments)
      .set({
        status: change.to,
        statusReason: change.reason,
        version: sql`${appointments.version} + 1`,
        cancelledBy: cancelling ? (change.cancelledBy ?? null) : null,
        cancelledAt: cancelling ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.id, id),
          eq(appointments.status, change.from),
          change.expectedVersion == null ? undefined : eq(appointments.version, change.expectedVersion),
        ),
      )
      .returning();
  },

  /**
   * Moves a confirmed appointment (#630). Compare-and-set on status and the start the caller read, so a
   * stale move matches no row. The blocked range moves with it.
   */
  updateAppointmentTimes(
    db: Executor,
    companyId: string,
    id: string,
    change: { expectedStartsAt: Date; startsAt: Date; endsAt: Date; expectedVersion?: number | null },
    bufferMs: number,
    now: Date,
  ) {
    const blockedEnd = new Date(change.endsAt.getTime() + bufferMs);
    return db
      .update(appointments)
      .set({
        startsAt: change.startsAt,
        endsAt: change.endsAt,
        // ISO strings, as in insertAppointment.
        blockedRange: sql`tstzrange(${change.startsAt.toISOString()}, ${blockedEnd.toISOString()}, '[)')`,
        version: sql`${appointments.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(appointments.companyId, companyId),
          eq(appointments.id, id),
          eq(appointments.status, "confirmed"),
          eq(appointments.startsAt, change.expectedStartsAt),
          change.expectedVersion == null ? undefined : eq(appointments.version, change.expectedVersion),
        ),
      )
      .returning();
  },

  /** The repeat-request ledger entry for one company, operation, actor and key (#630). */
  bookingRequest(db: Executor, companyId: string, operation: IdempotentOperation, actor: string, key: string) {
    return db
      .select({ requestHash: bookingRequests.requestHash, appointmentId: bookingRequests.appointmentId })
      .from(bookingRequests)
      .where(
        and(
          eq(bookingRequests.companyId, companyId),
          eq(bookingRequests.operation, operation),
          eq(bookingRequests.actor, actor),
          eq(bookingRequests.idempotencyKey, key),
        ),
      )
      .limit(1);
  },

  /** Writes a ledger entry. Returns no row when the entry already exists, so the caller can undo its write. */
  insertBookingRequest(db: Executor, companyId: string, entry: BookingRequestEntry, appointmentId: string, now: Date) {
    return db
      .insert(bookingRequests)
      .values({
        companyId,
        operation: entry.operation,
        actor: entry.actor,
        idempotencyKey: entry.key,
        requestHash: entry.hash,
        appointmentId,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ appointmentId: bookingRequests.appointmentId });
  },

  insertReminder(db: Executor, companyId: string, input: NewReminder, now: Date) {
    return db
      .insert(reminders)
      .values({
        companyId,
        appointmentId: input.appointmentId,
        channel: input.channel,
        sendAt: input.sendAt,
        status: "queued",
        createdAt: now,
      })
      .returning();
  },

  remindersFor(db: Executor, companyId: string, appointmentId: string) {
    return db
      .select()
      .from(reminders)
      .where(and(eq(reminders.companyId, companyId), eq(reminders.appointmentId, appointmentId)));
  },

  settingsRow(db: Executor, companyId: string) {
    return db.select().from(settings).where(eq(settings.companyId, companyId)).limit(1);
  },

  /** One row per company. Only the columns that were given are written on conflict. */
  upsertSettings(
    db: Executor,
    companyId: string,
    change: { token?: TokenColumns; conditions?: string[] },
    now: Date,
  ) {
    const token: TokenColumns = change.token ?? {
      calendlyTokenIv: null,
      calendlyTokenTag: null,
      calendlyTokenCiphertext: null,
    };
    const set: Record<string, unknown> = { updatedAt: now };
    if (change.token !== undefined) Object.assign(set, token);
    if (change.conditions !== undefined) set.bookingAssistantConditions = change.conditions;
    return db
      .insert(settings)
      .values({
        companyId,
        ...token,
        bookingAssistantConditions: change.conditions ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({ target: settings.companyId, set })
      .returning();
  },
};

function toCalendar(row: typeof calendars.$inferSelect): CalendarRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    name: row.name,
    timezone: row.timezone,
    availability: (row.availability as WeeklyAvailability | null) ?? null,
    bufferMinutes: row.bufferMinutes,
    minNoticeMinutes: row.minNoticeMinutes,
    slotIntervalMinutes: row.slotIntervalMinutes ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toHold(row: typeof holds.$inferSelect): HoldRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    calendarId: row.calendarId,
    staffUserId: row.staffUserId ?? null,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    expiresAt: row.expiresAt,
    releasedAt: row.releasedAt ?? null,
    createdAt: row.createdAt,
  };
}

function toAppointment(row: typeof appointments.$inferSelect): AppointmentRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    calendarId: row.calendarId,
    conversationId: row.conversationId,
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    customerPhone: row.customerPhone,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    status: row.status as AppointmentStatus,
    statusReason: row.statusReason,
    metadata: row.metadata ?? null,
    version: row.version,
    cancelledBy: (row.cancelledBy as CancelActor | null) ?? null,
    cancelledAt: row.cancelledAt ?? null,
    staffUserId: row.staffUserId ?? null,
    priceCents: row.priceCents ?? null,
    currency: row.currency ?? null,
    serviceId: row.serviceId ?? null,
    serviceVersion: row.serviceVersion ?? null,
    seriesId: row.seriesId ?? null,
    seriesIndex: row.seriesIndex ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toStaffHours(row: typeof staffHours.$inferSelect): StaffHoursRecord {
  return {
    companyId: row.companyId,
    staffUserId: row.staffUserId,
    timezone: row.timezone,
    availability: row.availability as WeeklyAvailability,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toTimeOff(row: typeof staffTimeOff.$inferSelect): TimeOffRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    staffUserId: row.staffUserId,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    reason: row.reason ?? null,
    createdAt: row.createdAt,
  };
}

function toReminder(row: typeof reminders.$inferSelect): ReminderRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    appointmentId: row.appointmentId,
    channel: row.channel as ReminderRecord["channel"],
    sendAt: row.sendAt,
    status: row.status as ReminderRecord["status"],
    createdAt: row.createdAt,
  };
}

function toSettings(row: typeof settings.$inferSelect | undefined): BookingSettings {
  return {
    hasCalendlyToken: Boolean(row && row.calendlyTokenCiphertext !== null),
    bookingAssistantConditions: row?.bookingAssistantConditions ?? [],
  };
}

/** Thrown inside a transaction when the ledger entry already exists, so the write rolls back (#630). */
class DuplicateBookingRequest extends Error {
  constructor() {
    super("duplicate booking request");
  }
}

/** Runs inside the write's transaction. Throws DuplicateBookingRequest when the entry already exists. */
async function recordRequest(
  exec: Executor,
  scope: string,
  entry: BookingRequestEntry | null | undefined,
  appointmentId: string,
  at: Date,
): Promise<void> {
  if (!entry) return;
  const rows = await bookingQueries.insertBookingRequest(exec, scope, entry, appointmentId, at);
  if (rows.length === 0) throw new DuplicateBookingRequest();
}

/** Postgres SQLSTATEs for exclusion (23P01) and unique (23505) violations, from the overlap guards. */
function isOverlapViolation(err: unknown): boolean {
  const direct = (err as { code?: unknown } | null)?.code;
  const nested = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return direct === "23P01" || direct === "23505" || nested === "23P01" || nested === "23505";
}

/** SQLSTATEs scoped to the linked-visit trigger (0054). A refusal rolls back the booking and its retry key. */
function linkedVisitConflict(err: unknown): "visit_review" | "visit_busy" | null {
  const error = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = error?.cause?.code ?? error?.code;
  if (code === "PZ001") return "visit_review";
  if (code === "PZ002") return "visit_busy";
  return null;
}

export function createDrizzleBookingStorage(options: DrizzleBookingStorageOptions): DrizzleBookingStorage {
  const db = options.db;
  const now = options.now ?? (() => new Date());
  // Reads the key only when a token method needs it, so construction never throws. The default box is cached.
  let defaultBox: SecretBox | undefined;
  const secretBox = (): SecretBox => {
    if (options.secretBox) return options.secretBox;
    defaultBox ??= createSecretBox();
    return defaultBox;
  };

  const hasConflict = async (
    exec: Executor,
    scope: string,
    calendarId: string,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    excludeId: string | null,
  ): Promise<boolean> => {
    const rows = await bookingQueries.conflicts(exec, scope, calendarId, startsAt, endsAt, bufferMs, excludeId);
    return rows.length > 0;
  };

  /**
   * Locks the staff member, then checks them across calendars and against their time off (#630). No-op without a
   * staff member. Time off is added under the same lock, so the two never miss each other.
   */
  const hasStaffConflict = async (
    exec: Executor,
    scope: string,
    staffUserId: string | null | undefined,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    excludeId: string | null,
  ): Promise<boolean> => {
    if (!staffUserId) return false;
    await bookingQueries.lockStaff(exec, scope, staffUserId);
    const rows = await bookingQueries.staffConflicts(exec, scope, staffUserId, startsAt, endsAt, bufferMs, excludeId);
    if (rows.length > 0) return true;
    const away = await bookingQueries.timeOffConflicts(exec, scope, staffUserId, startsAt, endsAt, bufferMs);
    return away.length > 0;
  };

  /**
   * Live holds block like a booking (#630). Call after the calendar lock and hasStaffConflict, whose locks are the
   * ones insertHold takes, so a hold and a booking for the same time never both land.
   */
  const hasHoldConflict = async (
    exec: Executor,
    scope: string,
    calendarId: string,
    staffUserId: string | null | undefined,
    startsAt: Date,
    endsAt: Date,
    bufferMs: number,
    now: Date,
    exceptHoldId: string | null,
  ): Promise<boolean> => {
    const rows = await bookingQueries.holdConflicts(
      exec, scope, calendarId, staffUserId ?? null, startsAt, endsAt, bufferMs, now, exceptHoldId,
    );
    return rows.length > 0;
  };

  const lockedReservationEligible = async (
    tx: Executor,
    scope: string,
    calendar: typeof calendars.$inferSelect,
    staffUserId: string | null | undefined,
    startsAt: Date,
    endsAt: Date,
    at: Date,
  ): Promise<boolean> => {
    // The caller holds the calendar lock and, for assigned staff, the same
    // advisory lock used by staff-hours writes. No stale service precheck.
    const hours = staffUserId ? (await bookingQueries.staffHoursRow(tx, scope, staffUserId))[0] : null;
    return reservationEligible(toCalendar(calendar), hours ? toStaffHours(hours) : null, startsAt, endsAt, at);
  };

  return {
    async insertCalendar(companyId, input, at) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async tx => {
        await bookingQueries.lockCalendarCreation(tx, scope);
        const rows = await bookingQueries.insertCalendar(tx, scope, input, at);
        return toCalendar(rows[0]!);
      });
    },

    async updateCalendar(companyId, id, input, expectedVersion, at) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async (tx) => {
        const rows = await bookingQueries.updateCalendarAtVersion(tx, scope, id, input, expectedVersion, at);
        if (rows[0]) return { ok: true as const, calendar: toCalendar(rows[0]) };
        const exists = await bookingQueries.calendarById(tx, scope, id);
        return { ok: false as const, reason: exists[0] ? ("stale" as const) : ("not_found" as const) };
      });
    },

    async insertHold(companyId, input, at) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async (tx): Promise<InsertHoldResult> => {
        await bookingQueries.scopeIfUnset(tx, scope);
        await bookingQueries.lockCompanyHolds(tx, scope);
        const calendar = (await bookingQueries.lockCalendar(tx, scope, input.calendarId))[0];
        if (!calendar) return { ok: false, reason: "calendar_not_found" };
        const bufferMs = calendar.bufferMinutes * MINUTE_MS;
        if (await hasConflict(tx, scope, input.calendarId, input.startsAt, input.endsAt, bufferMs, null)) {
          return { ok: false, reason: "overlap" };
        }
        if (await hasStaffConflict(tx, scope, input.staffUserId, input.startsAt, input.endsAt, bufferMs, null)) {
          return { ok: false, reason: "overlap" };
        }
        const lockAt = now();
        if (!(await lockedReservationEligible(tx, scope, calendar, input.staffUserId, input.startsAt, input.endsAt, lockAt))) {
          return { ok: false, reason: "overlap" };
        }
        if ((await bookingQueries.companyLiveHoldIds(tx, scope, lockAt)).length >= MAX_COMPANY_LIVE_HOLDS) {
          return { ok: false, reason: "hold_capacity" };
        }
        if (await hasHoldConflict(tx, scope, input.calendarId, input.staffUserId, input.startsAt, input.endsAt, bufferMs, lockAt, null)) {
          return { ok: false, reason: "overlap" };
        }
        // Start the requested TTL only when the reservation can actually be made.
        const ttlMs = input.expiresAt.getTime() - at.getTime();
        const rows = await bookingQueries.insertHold(tx, scope, { ...input, expiresAt: new Date(lockAt.getTime() + ttlMs) }, lockAt);
        return { ok: true, hold: toHold(rows[0]!) };
      });
    },

    async findHold(companyId, id) {
      const rows = await bookingQueries.holdById(db, requireCompanyId(companyId), id);
      return rows[0] ? toHold(rows[0]) : null;
    },

    async releaseHold(companyId, id) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async (tx) => {
        await bookingQueries.scopeIfUnset(tx, scope);
        // Wait for the exact tenant-owned row before sampling the storage clock.
        // An expiry during the wait is not a successful release.
        if (!(await bookingQueries.holdById(tx, scope, id, true))[0]) return false;
        return (await bookingQueries.releaseHold(tx, scope, id, now())).length === 1;
      });
    },

    async listLiveHolds(companyId, calendarId, staffUserId, range, at) {
      const rows = await bookingQueries.liveHoldsInRange(db, requireCompanyId(companyId), calendarId, staffUserId, range, at);
      return rows.map(toHold);
    },

    async findCalendar(companyId, id) {
      const rows = await bookingQueries.calendarById(db, requireCompanyId(companyId), id);
      return rows[0] ? toCalendar(rows[0]) : null;
    },

    async listCalendars(companyId) {
      const rows = await bookingQueries.calendars(db, requireCompanyId(companyId));
      return rows.map(toCalendar);
    },

    async insertAppointment(companyId, input, guard, at, request): Promise<InsertAppointmentResult> {
      const scope = requireCompanyId(companyId);
      try {
        return await db.transaction(async (tx): Promise<InsertAppointmentResult> => {
          const calendar = (await bookingQueries.lockCalendar(tx, scope, input.calendarId))[0];
          if (!calendar) return { ok: false, reason: "calendar_not_found" };
          if (request && (await bookingQueries.bookingRequest(tx, scope, request.operation, request.actor, request.key))[0]) {
            return { ok: false, reason: "duplicate_request" };
          }
          const bufferMs = calendar.bufferMinutes * MINUTE_MS;
          if (guard && (await hasConflict(tx, scope, input.calendarId, guard.startsAt, guard.endsAt, bufferMs, null))) {
            return { ok: false, reason: "overlap" };
          }
          if (guard && (await hasStaffConflict(tx, scope, input.staffUserId, guard.startsAt, guard.endsAt, bufferMs, null))) {
            return { ok: false, reason: "overlap" };
          }
          const holdId = guard?.holdId ?? null;
          let holdAt = now();
          if (holdId) {
            const held = (await bookingQueries.holdById(tx, scope, holdId, true))[0];
            // A request queued before expiry cannot consume a hold after it expires under lock.
            holdAt = now();
            if (
              !held ||
              held.releasedAt !== null ||
              held.expiresAt.getTime() <= holdAt.getTime() ||
              held.calendarId !== input.calendarId ||
              (held.staffUserId ?? null) !== (input.staffUserId ?? null) ||
              held.startsAt.getTime() !== input.startsAt.getTime() ||
              held.endsAt.getTime() !== input.endsAt.getTime()
            ) {
              return { ok: false, reason: "hold_invalid" };
            }
          }
          // A live hold is not a permission to bypass present calendar/staff
          // eligibility. Keep the original receipt untouched on conflict.
          if (holdId && !(await lockedReservationEligible(tx, scope, calendar, input.staffUserId, input.startsAt, input.endsAt, holdAt))) {
            return { ok: false, reason: "overlap" };
          }
          if (
            guard &&
            (await hasHoldConflict(tx, scope, input.calendarId, input.staffUserId, guard.startsAt, guard.endsAt, bufferMs, holdAt, holdId))
          ) {
            return { ok: false, reason: "overlap" };
          }
          if (holdId && (await bookingQueries.releaseHold(tx, scope, holdId, holdAt)).length !== 1) {
            return { ok: false, reason: "hold_invalid" };
          }
          const rows = await bookingQueries.insertAppointment(tx, scope, input, bufferMs, at);
          const record = toAppointment(rows[0]!);
          await recordRequest(tx, scope, request, record.id, at);
          return { ok: true, record };
        });
      } catch (err) {
        if (err instanceof DuplicateBookingRequest) return { ok: false, reason: "duplicate_request" };
        if (isOverlapViolation(err)) return { ok: false, reason: "overlap" };
        throw err;
      }
    },

    async insertSeries(companyId, inputs, guards, at, request): Promise<InsertSeriesResult> {
      const scope = requireCompanyId(companyId);
      const first = inputs[0];
      if (!first || inputs.length !== guards.length || guards.some((guard, i) => guard.holdId || guard.calendarId !== inputs[i]?.calendarId ||
        (guard.staffUserId ?? null) !== (inputs[i]?.staffUserId ?? null) || guard.startsAt.getTime() !== inputs[i]?.startsAt.getTime() ||
        guard.endsAt.getTime() !== inputs[i]?.endsAt.getTime()) || inputs.some(input => input.calendarId !== first.calendarId || input.staffUserId !== first.staffUserId)) {
        throw new Error("insertSeries requires one calendar/staff and one guard per visit without hold override");
      }
      try {
        return await db.transaction(async (tx): Promise<InsertSeriesResult> => {
          // One calendar and one staff member for the whole series, so one lock of each covers every visit.
          const calendar = (await bookingQueries.lockCalendar(tx, scope, first.calendarId))[0];
          if (!calendar || inputs.some((input) => input.calendarId !== first.calendarId)) {
            return { ok: false, reason: "calendar_not_found" };
          }
          if (request && (await bookingQueries.bookingRequest(tx, scope, request.operation, request.actor, request.key))[0]) {
            return { ok: false, reason: "duplicate_request" };
          }
          const bufferMs = calendar.bufferMinutes * MINUTE_MS;
          const positions: number[] = [];
          for (const [i, guard] of guards.entries()) {
            if (
              (await hasConflict(tx, scope, first.calendarId, guard.startsAt, guard.endsAt, bufferMs, null)) ||
              (await hasStaffConflict(tx, scope, inputs[i]!.staffUserId, guard.startsAt, guard.endsAt, bufferMs, null)) ||
              (await hasHoldConflict(tx, scope, first.calendarId, inputs[i]!.staffUserId, guard.startsAt, guard.endsAt, bufferMs, now(), null))
            ) {
              positions.push(i);
            }
          }
          if (positions.length > 0) return { ok: false, reason: "overlap", positions };
          const records: AppointmentRecord[] = [];
          for (const input of inputs) {
            const rows = await bookingQueries.insertAppointment(tx, scope, input, bufferMs, at);
            records.push(toAppointment(rows[0]!));
          }
          await recordRequest(tx, scope, request, records[0]!.id, at);
          return { ok: true, records };
        });
      } catch (err) {
        if (err instanceof DuplicateBookingRequest) return { ok: false, reason: "duplicate_request" };
        // The exclusion constraint caught a clash the checks above missed; which visit is unknown, so name none.
        if (isOverlapViolation(err)) return { ok: false, reason: "overlap", positions: [] };
        throw err;
      }
    },

    async listSeries(companyId, seriesId) {
      const rows = await bookingQueries.seriesAppointments(db, requireCompanyId(companyId), seriesId);
      return rows.map(toAppointment);
    },

    async findBookingRequest(companyId, operation, actor, key) {
      const rows = await bookingQueries.bookingRequest(db, requireCompanyId(companyId), operation, actor, key);
      return rows[0] ?? null;
    },

    async findAppointment(companyId, id) {
      const rows = await bookingQueries.appointmentById(db, requireCompanyId(companyId), id);
      return rows[0] ? toAppointment(rows[0]) : null;
    },

    async listAppointments(companyId, calendarId, range) {
      const rows = await bookingQueries.listAppointmentsInRange(db, requireCompanyId(companyId), calendarId, range);
      return rows.map(toAppointment);
    },

    async transitionAppointment(companyId, id, change: TransitionChange, at): Promise<TransitionResult> {
      const scope = requireCompanyId(companyId);
      try {
        return await db.transaction(async (tx): Promise<TransitionResult> => {
          const first = (await bookingQueries.appointmentById(tx, scope, id))[0];
          if (!first) return { ok: false, reason: "not_found" };
          // Lock the calendar, then read the row again. Two confirmations on one calendar run one at a time.
          const calendar = (await bookingQueries.lockCalendar(tx, scope, first.calendarId))[0];
          const current = (await bookingQueries.appointmentById(tx, scope, id))[0];
          if (!current) return { ok: false, reason: "not_found" };
          const req = change.request;
          if (req && (await bookingQueries.bookingRequest(tx, scope, req.operation, req.actor, req.key))[0]) {
            return { ok: false, reason: "duplicate_request" };
          }
          if (current.status !== change.from) return { ok: false, reason: "stale_status" };
          if (change.expectedVersion != null && current.version !== change.expectedVersion) {
            return { ok: false, reason: "stale_status" };
          }
          if (change.to === "confirmed" && change.guard && calendar) {
            const bufferMs = calendar.bufferMinutes * MINUTE_MS;
            if (await hasConflict(tx, scope, current.calendarId, current.startsAt, current.endsAt, bufferMs, id)) {
              return { ok: false, reason: "overlap" };
            }
            if (await hasStaffConflict(tx, scope, current.staffUserId, current.startsAt, current.endsAt, bufferMs, id)) {
              return { ok: false, reason: "overlap" };
            }
            if (
              await hasHoldConflict(tx, scope, current.calendarId, current.staffUserId, current.startsAt, current.endsAt, bufferMs, now(), null)
            ) {
              return { ok: false, reason: "overlap" };
            }
          }
          const rows = await bookingQueries.updateAppointmentStatus(tx, scope, id, change, at);
          if (rows.length === 0) return { ok: false, reason: "stale_status" };
          await recordRequest(tx, scope, change.request, id, at);
          return { ok: true, record: toAppointment(rows[0]!) };
        });
      } catch (err) {
        if (err instanceof DuplicateBookingRequest) return { ok: false, reason: "duplicate_request" };
        const visitConflict = linkedVisitConflict(err);
        if (visitConflict) return { ok: false, reason: visitConflict };
        if (isOverlapViolation(err)) return { ok: false, reason: "overlap" };
        throw err;
      }
    },

    async rescheduleAppointment(companyId, id, change: RescheduleChange, at): Promise<RescheduleResult> {
      const scope = requireCompanyId(companyId);
      try {
        return await db.transaction(async (tx): Promise<RescheduleResult> => {
          const first = (await bookingQueries.appointmentById(tx, scope, id))[0];
          if (!first) return { ok: false, reason: "not_found" };
          // Lock the calendar, then read the row again, as in transitionAppointment.
          const calendar = (await bookingQueries.lockCalendar(tx, scope, first.calendarId))[0];
          const current = (await bookingQueries.appointmentById(tx, scope, id))[0];
          if (!current || !calendar) return { ok: false, reason: "not_found" };
          const req = change.request;
          if (req && (await bookingQueries.bookingRequest(tx, scope, req.operation, req.actor, req.key))[0]) {
            return { ok: false, reason: "duplicate_request" };
          }
          if (current.status !== "confirmed" || current.startsAt.getTime() !== change.expectedStartsAt.getTime()) {
            return { ok: false, reason: "stale" };
          }
          if (change.expectedVersion != null && current.version !== change.expectedVersion) {
            return { ok: false, reason: "stale" };
          }
          const bufferMs = calendar.bufferMinutes * MINUTE_MS;
          if (await hasConflict(tx, scope, current.calendarId, change.startsAt, change.endsAt, bufferMs, id)) {
            return { ok: false, reason: "overlap" };
          }
          if (await hasStaffConflict(tx, scope, current.staffUserId, change.startsAt, change.endsAt, bufferMs, id)) {
            return { ok: false, reason: "overlap" };
          }
          if (
            await hasHoldConflict(tx, scope, current.calendarId, current.staffUserId, change.startsAt, change.endsAt, bufferMs, now(), null)
          ) {
            return { ok: false, reason: "overlap" };
          }
          const rows = await bookingQueries.updateAppointmentTimes(tx, scope, id, change, bufferMs, at);
          if (rows.length === 0) return { ok: false, reason: "stale" };
          await recordRequest(tx, scope, change.request, id, at);
          return { ok: true, record: toAppointment(rows[0]!) };
        });
      } catch (err) {
        if (err instanceof DuplicateBookingRequest) return { ok: false, reason: "duplicate_request" };
        const visitConflict = linkedVisitConflict(err);
        if (visitConflict) return { ok: false, reason: visitConflict };
        if (isOverlapViolation(err)) return { ok: false, reason: "overlap" };
        throw err;
      }
    },

    async listStaffAppointments(companyId, staffUserId, range) {
      const rows = await bookingQueries.staffAppointmentsInRange(db, requireCompanyId(companyId), staffUserId, range);
      return rows.map(toAppointment);
    },

    async findService(companyId, serviceId): Promise<CatalogueService | null> {
      const scope = requireCompanyId(companyId);
      const result = await bookingQueries.serviceById(db, scope, serviceId, options.lockCatalogueForTransaction === true);
      const row = (result as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
      if (!row) return null;
      return {
        id: String(row.id),
        companyId: String(row.company_id),
        pricingMode: row.pricing_mode === "hourly" ? "hourly" : "fixed",
        rateCents: Number(row.rate_cents),
        currency: String(row.currency),
        durationMinutes: Number(row.duration_minutes),
        active: row.active === true,
        version: Number(row.version),
      };
    },

    async isActiveStaff(companyId, userId) {
      const scope = requireCompanyId(companyId);
      // The check compares against app.company_id, so it runs in a transaction that carries it.
      return db.transaction(async (tx) => {
        await bookingQueries.scopeIfUnset(tx, scope);
        const result = await bookingQueries.staffIsActive(tx, scope, userId);
        return (result as unknown as { rows: Array<{ active: unknown }> }).rows[0]?.active === true;
      });
    },

    async findStaffHours(companyId, staffUserId) {
      const rows = await bookingQueries.staffHoursRow(db, requireCompanyId(companyId), staffUserId);
      return rows[0] ? toStaffHours(rows[0]) : null;
    },

    async saveStaffHours(companyId, staffUserId, input, expectedVersion, at): Promise<SaveStaffHoursResult> {
      const scope = requireCompanyId(companyId);
      // The 0055 trigger checks the staff member against app.company_id, so the write carries it.
      return db.transaction(async (tx): Promise<SaveStaffHoursResult> => {
        await bookingQueries.scopeIfUnset(tx, scope);
        await bookingQueries.lockStaff(tx, scope, staffUserId);
        const rows =
          expectedVersion === undefined
            ? await bookingQueries.upsertStaffHours(tx, scope, staffUserId, input, at)
            : await bookingQueries.updateStaffHoursAtVersion(tx, scope, staffUserId, input, expectedVersion, at);
        return rows[0] ? { ok: true, record: toStaffHours(rows[0]) } : { ok: false, reason: "version_conflict" };
      });
    },

    async deleteStaffHours(companyId, staffUserId) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async (tx) => {
        await bookingQueries.scopeIfUnset(tx, scope);
        await bookingQueries.lockStaff(tx, scope, staffUserId);
        return (await bookingQueries.deleteStaffHours(tx, scope, staffUserId)).length > 0;
      });
    },

    async listTimeOff(companyId, staffUserId, range) {
      const rows = await bookingQueries.timeOffInRange(db, requireCompanyId(companyId), staffUserId, range);
      return rows.map(toTimeOff);
    },

    async insertTimeOff(companyId, input, at) {
      const scope = requireCompanyId(companyId);
      return db.transaction(async (tx) => {
        await bookingQueries.scopeIfUnset(tx, scope);
        // Same lock as a booking with this person, so a booking cannot land inside time off being added.
        await bookingQueries.lockStaff(tx, scope, input.staffUserId);
        const rows = await bookingQueries.insertTimeOff(tx, scope, input, at);
        return toTimeOff(rows[0]!);
      });
    },

    async deleteTimeOff(companyId, staffUserId, id) {
      const rows = await bookingQueries.deleteTimeOff(db, requireCompanyId(companyId), staffUserId, id);
      return rows.length > 0;
    },

    async insertReminder(companyId, input, at) {
      const scope = requireCompanyId(companyId);
      const parent = (await bookingQueries.appointmentById(db, scope, input.appointmentId))[0];
      if (!parent) return null;
      const rows = await bookingQueries.insertReminder(db, scope, input, at);
      return toReminder(rows[0]!);
    },

    async listReminders(companyId, appointmentId) {
      const rows = await bookingQueries.remindersFor(db, requireCompanyId(companyId), appointmentId);
      return rows.map(toReminder);
    },

    async getSettings(companyId) {
      const rows = await bookingQueries.settingsRow(db, requireCompanyId(companyId));
      return toSettings(rows[0]);
    },

    async saveSettings(companyId, patch) {
      const scope = requireCompanyId(companyId);
      // Encrypt before any query is built. A missing key throws here and nothing is written.
      let token: TokenColumns | undefined;
      if (patch.calendlyAccessToken === null) {
        token = { calendlyTokenIv: null, calendlyTokenTag: null, calendlyTokenCiphertext: null };
      } else if (typeof patch.calendlyAccessToken === "string") {
        token = sealCalendlyTokenColumns(secretBox(), patch.calendlyAccessToken);
      }
      const rows = await bookingQueries.upsertSettings(
        db,
        scope,
        { token, conditions: patch.bookingAssistantConditions },
        now(),
      );
      return toSettings(rows[0]);
    },

    async readCalendlyToken(companyId) {
      const row = (await bookingQueries.settingsRow(db, requireCompanyId(companyId)))[0];
      // No token stored: return before the key is needed, as before.
      if (!row || row.calendlyTokenCiphertext === null) return null;
      return openCalendlyTokenColumns(secretBox(), row);
    },

    async calendarNumberOf(companyId, calendarId) {
      const rows = await bookingQueries.calendarNumberById(db, requireCompanyId(companyId), calendarId);
      return rows[0]?.calendarNumber ?? null;
    },

    async calendarIdForNumber(companyId, calendarNumber) {
      const rows = await bookingQueries.calendarIdByNumber(db, requireCompanyId(companyId), calendarNumber);
      return rows[0]?.id ?? null;
    },
  };
}
