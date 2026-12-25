/**
 * Booking service: calendars, availability, booking, waitlist, status transitions and reminders.
 * Port of BookingRuntime.php and the appointment model, with the gaps in the PHP closed:
 *   - available() returned busy rows only. This returns free slots from working hours, timezone and buffer.
 *   - book() had no overlap check. This checks inside storage, atomically.
 *   - Status changes were unchecked. They now follow the state machine.
 *
 * Every method takes companyId first and calls requireCompanyId() before anything else. The service is
 * disabled unless the feature flag is on: every method then throws a 503 ChatbotError.
 */
import { randomUUID } from "node:crypto";
import { ChatbotError, requireCompanyId } from "../chatbot-scope.ts";
import { emitBridgeEvent } from "../../../connectors/bridge/event-bus.ts";
import { coveredByWindows, generateSlots, intersectWindows, intervalsConflict, workingWindows } from "./availability.ts";
import type { BookingRequestEntry, BookingStorage, OverlapGuard } from "./booking-storage.ts";
import {
  assertIdempotencyKey,
  decideReplay,
  requestFingerprint,
  type IdempotentOperation,
} from "./idempotency.ts";
import { isBookingsEnabled } from "./flags.ts";
import { assertTransition } from "./state-machine.ts";
import {
  BookingValidationError,
  validateAppointmentInput,
  validateSeriesId,
  validateSeriesInput,
  MAX_SERIES_VISITS,
  SERIES_STEP_DAYS,
  validateCalendarInput,
  validateCalendarUpdate,
  validateHoldInput,
  validateHoldId,
  validateAvailabilityQuery,
  validateRangeQuery,
  validateReason,
  validateReminderInput,
  validateRescheduleInput,
  validateStaffHoursInput,
  validateStaffUserId,
  validateTimeOffId,
  validateTimeOffInput,
  MAX_TIME_OFF_DAYS,
  type AppointmentInput,
} from "./validation.ts";
import { resolveLocalStart } from "./local-time.ts";
import { seriesVisitTimes } from "./series.ts";
import { priceForBooking, type BookingPrice } from "./pricing.ts";
import { assertReschedulable } from "./reschedule-policy.ts";
import {
  NOOP_EVENT_SINK,
  createBookingEvent,
  type BookingEventName,
  type BookingEventSink,
} from "./webhooks.ts";
import {
  CANCEL_ACTORS,
  type AppointmentRecord,
  type AppointmentStatus,
  type CalendarRecord,
  type HoldRecord,
  type CancelActor,
  type Interval,
  type NewAppointment,
  type NewCalendar,
  type ReminderRecord,
  type StaffHoursRecord,
  type TimeOffRecord,
} from "./types.ts";

const MINUTE_MS = 60_000;

/**
 * Repeat-request options for a write (#630). With idempotencyKey set, the same key from the same actor for the same
 * request returns the booking it made the first time (no second write, no second event). The same key with a
 * different request is a 409. The actor is who sent it, such as "user:<id>", and names its own key space.
 */
export interface BookingWriteOptions {
  idempotencyKey?: string;
  actor?: string;
}

export interface CancelOptions extends BookingWriteOptions {
  /** Who cancelled. Defaults to owner. */
  by?: CancelActor;
  /** The version the caller read. A booking that changed since then is refused with 409. */
  expectedVersion?: number;
}

export interface RescheduleOptions extends BookingWriteOptions {
  expectedVersion?: number;
}

/** A repeating booking (#706): its id and every visit, in visit order. */
export interface SeriesResult {
  seriesId: string;
  appointments: AppointmentRecord[];
}

/** Which visits of a series to cancel (#706). */
export interface CancelSeriesOptions {
  /** Who cancelled. Defaults to owner. */
  by?: CancelActor;
  /** Cancel this visit number and the ones after it (1 is the first visit). Defaults to 1. */
  fromVisit?: number;
  /** Exact future visits last reviewed by the operator; stale/changed set is rejected. */
  expectedVisits?: Array<{ id: string; version: number }>;
}

const ACTOR_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;

function assertActor(actor: unknown): string {
  if (typeof actor !== "string" || !ACTOR_PATTERN.test(actor)) {
    throw new ChatbotError("Validation failed: a repeat-request key needs a valid actor", 422);
  }
  return actor;
}

function assertVersion(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ChatbotError("Validation failed: expected version must be a whole number from 1", 422);
  }
  return value;
}

function assertCancelActor(value: unknown): CancelActor {
  if (value === undefined) return "owner";
  if (typeof value !== "string" || !(CANCEL_ACTORS as readonly string[]).includes(value)) {
    throw new ChatbotError("Validation failed: cancelled by must be customer, owner or system", 422);
  }
  return value as CancelActor;
}

export interface AvailabilityResult {
  calendarId: string;
  timezone: string;
  durationMinutes: number;
  from: string;
  to: string;
  /** Free slots, ISO 8601 UTC. */
  slots: Array<{ start: string; end: string }>;
  /** Confirmed bookings in the range, times only. Customer details are never returned. */
  busy: Array<{ start: string; end: string }>;
}

export interface BookingServiceDeps {
  storage: BookingStorage;
  now?: () => Date;
  /** Defaults to the CHATBOT_BOOKINGS_ENABLED flag. Tests pass it explicitly. */
  enabled?: boolean;
  /** Signed fixed-slot callers require the current catalogue duration for each new booking. */
  requireExactCatalogueDuration?: boolean;
  events?: BookingEventSink;
  /** Transactional callers may defer the existing bridge until their outer commit. */
  bridgeEvent?: typeof emitBridgeEvent;
  /**
   * Records that a customer who books and gives an email may get email about that booking (#553). The pre-send gate
   * reads these records. A failure is logged by the caller's recorder and never fails the booking.
   */
  consent?: BookingConsentRecorder;
}

export interface BookingConsentRecorder {
  record(input: { companyId: string; channel: "email"; address: string; action: "opt_in"; source: "contact"; at: Date }): Promise<void>;
}

export interface BookingService {
  createCalendar(companyId: string, input: unknown): Promise<CalendarRecord>;
  /**
   * Holds a time for a few minutes while a customer finishes booking (#630, Scheduled hold()). The same checks as a
   * booking apply. A live hold blocks the time for everyone else; book with its hold_id to take it over.
   */
  holdSlot(companyId: string, input: unknown): Promise<HoldRecord>;
  /** Lets a live hold go early. False when it is missing, already used or already expired. */
  releaseHold(companyId: string, holdId: string): Promise<boolean>;
  /** Owner edit of a calendar's name, timezone, hours, breaks, buffer and minimum notice (#630). 409 when stale. */
  updateCalendar(companyId: string, calendarId: string, input: unknown): Promise<CalendarRecord>;
  listCalendars(companyId: string): Promise<CalendarRecord[]>;
  getAvailability(companyId: string, calendarId: string, query: unknown): Promise<AvailabilityResult>;
  listAppointments(companyId: string, calendarId: string, query: unknown): Promise<AppointmentRecord[]>;
  book(companyId: string, input: unknown, options?: BookingWriteOptions): Promise<AppointmentRecord>;
  waitlist(companyId: string, input: unknown, options?: BookingWriteOptions): Promise<AppointmentRecord>;
  /**
   * Books a repeating clean (#706, booking side): every week, fortnight or four weeks, for 2 to 26 visits. Each visit is
   * an ordinary confirmed booking at the first visit's local time. Every visit is checked; if any fails, nothing is
   * booked and the error names the visits. With an idempotency key, a repeat returns the same series.
   */
  bookSeries(companyId: string, input: unknown, options?: BookingWriteOptions): Promise<SeriesResult>;
  /** The visits of a repeating booking, in visit order. 404 when the series is not this company's. */
  listSeries(companyId: string, seriesId: unknown): Promise<AppointmentRecord[]>;
  /**
   * Cancels the visits of a series that have not started yet and are still confirmed or waitlisted, from fromVisit on.
   * Visits already over, or already cancelled, stay as they are. Returns the visits it cancelled.
   */
  cancelSeries(companyId: string, seriesId: unknown, reason?: unknown, options?: CancelSeriesOptions): Promise<AppointmentRecord[]>;
  /** Moves an appointment to a new status, following the state machine. */
  transition(
    companyId: string,
    appointmentId: string,
    to: AppointmentStatus,
    reason?: unknown,
  ): Promise<AppointmentRecord>;
  /** Cancels. Records who cancelled (default owner); refuses a stale expected version (#630). */
  cancel(companyId: string, appointmentId: string, reason?: unknown, options?: CancelOptions): Promise<AppointmentRecord>;
  /**
   * Moves a confirmed appointment to a new time (#630). Body: starts_at and ends_at, or local_start in
   * the calendar's timezone (keeps the length). The new time must be in the future, within 366 days,
   * inside working hours and free of other confirmed appointments.
   */
  reschedule(
    companyId: string,
    appointmentId: string,
    input: unknown,
    options?: RescheduleOptions,
  ): Promise<AppointmentRecord>;
  /** Promotes a waitlisted appointment to confirmed. Fails with 409 if its slot is now taken. */
  promote(companyId: string, appointmentId: string): Promise<AppointmentRecord>;
  scheduleReminder(companyId: string, appointmentId: string, input: unknown): Promise<ReminderRecord>;
  listReminders(companyId: string, appointmentId: string): Promise<ReminderRecord[]>;

  /** The staff member's own weekly hours, or null when only the calendar's hours apply (#630). */
  getStaffHours(companyId: string, staffUserId: unknown): Promise<StaffHoursRecord | null>;
  /**
   * Sets the staff member's weekly hours (#630). Body: timezone and availability (the calendar's weekly JSON). With
   * expectedVersion, refuses with 409 when the stored hours changed since they were read. Existing bookings stay.
   */
  setStaffHours(
    companyId: string,
    staffUserId: unknown,
    input: unknown,
    options?: { expectedVersion?: unknown },
  ): Promise<StaffHoursRecord>;
  /** Removes the staff member's own hours, so only the calendar's apply again. False when none were stored. */
  clearStaffHours(companyId: string, staffUserId: unknown): Promise<boolean>;
  /** The staff member's time off overlapping from..to (at most 366 days), earliest first (#630). */
  listTimeOff(companyId: string, staffUserId: unknown, query: unknown): Promise<TimeOffRecord[]>;
  /**
   * Adds time off (#630). Body: starts_at, ends_at, optional reason. Bookings already confirmed in that time stay as
   * they are and come back in overlappingBookings, so the owner can move them.
   */
  addTimeOff(
    companyId: string,
    staffUserId: unknown,
    input: unknown,
  ): Promise<{ timeOff: TimeOffRecord; overlappingBookings: AppointmentRecord[] }>;
  /** False when no such time off belongs to this staff member in the company. */
  removeTimeOff(companyId: string, staffUserId: unknown, timeOffId: unknown): Promise<boolean>;
}

function toIso(date: Date): string {
  return date.toISOString();
}

function summarise(record: AppointmentRecord): Record<string, unknown> {
  return {
    appointment_id: record.id,
    calendar_id: record.calendarId,
    status: record.status,
    starts_at: toIso(record.startsAt),
    ends_at: toIso(record.endsAt),
    staff_user_id: record.staffUserId,
    price_cents: record.priceCents,
    currency: record.currency,
    service_id: record.serviceId,
    service_version: record.serviceVersion,
  };
}

/** Business fields sent with booking.created (#359). The bridge belongs to the same company as the booking. */
export function bookingEventData(record: AppointmentRecord): Record<string, unknown> {
  return {
    bookingId: record.id,
    calendarId: record.calendarId,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    status: record.status,
    customerName: record.customerName,
    customerEmail: record.customerEmail,
    customerPhone: record.customerPhone,
    staffUserId: record.staffUserId,
    priceCents: record.priceCents,
    currency: record.currency,
    serviceId: record.serviceId,
    serviceVersion: record.serviceVersion,
  };
}

export function createBookingService(deps: BookingServiceDeps): BookingService {
  const storage = deps.storage;
  const now = deps.now ?? (() => new Date());
  const enabled = deps.enabled ?? isBookingsEnabled();
  const events = deps.events ?? NOOP_EVENT_SINK;

  const ensureEnabled = (): void => {
    if (!enabled) throw new ChatbotError("Bookings are not enabled", 503);
  };

  const requireCalendar = async (companyId: string, calendarId: string): Promise<CalendarRecord> => {
    const calendar = await storage.findCalendar(companyId, calendarId);
    if (!calendar) throw new ChatbotError("Calendar not found", 404);
    return calendar;
  };

  const requireAppointment = async (companyId: string, appointmentId: string): Promise<AppointmentRecord> => {
    const appointment = await storage.findAppointment(companyId, appointmentId);
    if (!appointment) throw new ChatbotError("Appointment not found", 404);
    return appointment;
  };

  /** The staff member must be an active member of this company (#630). The database trigger checks it again. */
  const requireActiveStaff = async (scope: string, staffUserId: string | null): Promise<void> => {
    if (staffUserId === null) return;
    if (!(await storage.isActiveStaff(scope, staffUserId))) {
      throw new ChatbotError("That staff member is not available for this business", 422);
    }
  };

  /**
   * Working windows for a booking (#630): the calendar's hours, narrowed to the staff member's own hours when they
   * have some stored. A staff member without stored hours follows the calendar's.
   */
  const bookableWindows = async (
    scope: string,
    calendar: CalendarRecord,
    staffUserId: string | null,
    from: Date,
    to: Date,
  ): Promise<{ windows: Interval[]; calendarWindows: Interval[] }> => {
    const calendarWindows = workingWindows(calendar, from, to);
    if (staffUserId === null) return { windows: calendarWindows, calendarWindows };
    const hours = await storage.findStaffHours(scope, staffUserId);
    if (!hours) return { windows: calendarWindows, calendarWindows };
    return { windows: intersectWindows(calendarWindows, workingWindows(hours, from, to)), calendarWindows };
  };

  /** A new or moved start must be at least the calendar's minimum notice away (#630). 0 minutes allows any future time. */
  const requireNotice = (calendar: CalendarRecord, startsAt: Date, at: Date): void => {
    const notice = calendar.minNoticeMinutes;
    if (notice > 0 && startsAt.getTime() < at.getTime() + notice * MINUTE_MS) {
      throw new ChatbotError(`This calendar needs at least ${describeMinutes(notice)} notice`, 422);
    }
  };

  /** The time must sit inside the calendar's hours and, with a staff member, inside theirs (#630). */
  const requireWithinHours = async (
    scope: string,
    calendar: CalendarRecord,
    staffUserId: string | null,
    startsAt: Date,
    endsAt: Date,
  ): Promise<void> => {
    const { windows, calendarWindows } = await bookableWindows(scope, calendar, staffUserId, startsAt, endsAt);
    if (!coveredByWindows(calendarWindows, startsAt, endsAt)) {
      throw new ChatbotError("Requested time is outside working hours", 422);
    }
    if (!coveredByWindows(windows, startsAt, endsAt)) {
      throw new ChatbotError("Requested time is outside that staff member's working hours", 422);
    }
  };

  /**
   * Time off blocks the staff member, with the calendar's buffer, as a booking does (#630). Storage checks it again
   * under the staff lock, so time off added in the meantime still wins (409 then).
   */
  const requireNotAway = async (
    scope: string,
    calendar: CalendarRecord,
    staffUserId: string | null,
    startsAt: Date,
    endsAt: Date,
  ): Promise<void> => {
    if (staffUserId === null) return;
    const bufferMs = calendar.bufferMinutes * MINUTE_MS;
    const away = await storage.listTimeOff(scope, staffUserId, {
      from: new Date(startsAt.getTime() - bufferMs),
      to: new Date(endsAt.getTime() + bufferMs),
    });
    if (away.some((off) => intervalsConflict(off.startsAt, off.endsAt, startsAt, endsAt, bufferMs))) {
      throw new ChatbotError("That staff member is away at that time", 422);
    }
  };

  /** Price from this company's service catalogue (#630). Never from the caller. */
  const priceFromCatalogue = async (
    scope: string,
    serviceId: string | null,
    startsAt: Date,
    endsAt: Date,
  ): Promise<(BookingPrice & { serviceId: string; serviceVersion: number }) | null> => {
    if (serviceId === null) {
      if (deps.requireExactCatalogueDuration) throw new ChatbotError("Service required for this booking", 422);
      return null;
    }
    const row = await storage.findService(scope, serviceId);
    if (!row) throw new ChatbotError("Service not found", 404);
    if (deps.requireExactCatalogueDuration && endsAt.getTime() - startsAt.getTime() !== row.durationMinutes * MINUTE_MS) {
      throw new ChatbotError("Service duration changed; choose new availability", 422);
    }
    // The booking keeps which service and version priced it (migration 0053), for the quote handoff (#668).
    return { ...priceForBooking(row, startsAt, endsAt), serviceId: row.id, serviceVersion: row.version };
  };

  const emit = async (companyId: string, name: BookingEventName, payload: Record<string, unknown>) => {
    await events.emit(companyId, createBookingEvent(name, payload, now()));
  };

  /** The customer gave this email to book, so booking messages to it are allowed. An opt-out still wins. */
  const recordBookingConsent = async (scope: string, record: AppointmentRecord): Promise<void> => {
    const email = record.customerEmail;
    if (!deps.consent || typeof email !== "string" || email.trim() === "") return;
    try {
      await deps.consent.record({ companyId: scope, channel: "email", address: email, action: "opt_in", source: "contact", at: now() });
    } catch {
      // The booking stands. Without the record the reminder is refused as no_consent, which errs on the side of not sending.
    }
  };

  /**
   * Runs a write under a repeat-request key, when one is given (#630). Returns the stored booking when the same
   * request was already done (replayed true), so the caller skips its events. A race that loses to an identical
   * request at the storage step replays too.
   */
  const withRepeatKey = async (
    scope: string,
    operation: IdempotentOperation,
    options: BookingWriteOptions | undefined,
    request: unknown,
    write: (entry: BookingRequestEntry | null) => Promise<AppointmentRecord | "duplicate_request">,
  ): Promise<{ record: AppointmentRecord; replayed: boolean }> => {
    if (options?.idempotencyKey === undefined) {
      const record = await write(null);
      if (record === "duplicate_request") throw new ChatbotError("Duplicate request", 409);
      return { record, replayed: false };
    }
    const key = assertIdempotencyKey(options.idempotencyKey);
    const actor = assertActor(options.actor);
    const hash = requestFingerprint(scope, operation, actor, request);
    const replay = async (): Promise<AppointmentRecord | null> => {
      const stored = await storage.findBookingRequest(scope, operation, actor, key);
      const decision = decideReplay(stored ? { fingerprint: stored.requestHash, result: stored.appointmentId } : null, hash);
      if (decision.kind === "new") return null;
      return requireAppointment(scope, decision.result);
    };
    const earlier = await replay();
    if (earlier) return { record: earlier, replayed: true };
    const record = await write({ operation, actor, key, hash });
    if (record !== "duplicate_request") return { record, replayed: false };
    const raced = await replay();
    if (!raced) throw new ChatbotError("Duplicate request", 409);
    return { record: raced, replayed: true };
  };

  /** Shared path for book() and waitlist(). Validates, checks working hours, then writes. */
  const createAppointment = async (
    scope: string,
    input: unknown,
    status: "confirmed" | "waitlisted",
    options?: BookingWriteOptions,
  ): Promise<{ record: AppointmentRecord; replayed: boolean }> => {
    const now0 = now();
    // Normalize the immutable request before looking up the existing receipt. Only a
    // new write may depend on today's clock, calendar, staff or catalogue state.
    const value: AppointmentInput = validateAppointmentInput(input, null);
    const done = await withRepeatKey(scope, "create", options, { status, value }, async (entry) => {
      if (value.startsAt.getTime() < now0.getTime()) {
        throw new BookingValidationError(["starts_at must not be in the past"]);
      }
      const calendar = await requireCalendar(scope, value.calendarId);
      requireNotice(calendar, value.startsAt, now0);
      if (value.holdId && status !== "confirmed") {
        throw new BookingValidationError(["hold_id can only be used to confirm a booking"]);
      }

      await requireActiveStaff(scope, value.staffUserId);
      await requireWithinHours(scope, calendar, value.staffUserId, value.startsAt, value.endsAt);
      await requireNotAway(scope, calendar, value.staffUserId, value.startsAt, value.endsAt);
      const price = await priceFromCatalogue(scope, value.serviceId, value.startsAt, value.endsAt);

      const guard: OverlapGuard | null =
        status === "confirmed"
          ? {
              calendarId: calendar.id,
              startsAt: value.startsAt,
              endsAt: value.endsAt,
              bufferMs: calendar.bufferMinutes * MINUTE_MS,
              staffUserId: value.staffUserId,
              holdId: value.holdId ?? null,
            }
          : null;

      const result = await storage.insertAppointment(
        scope,
        {
          calendarId: calendar.id,
          conversationId: value.conversationId,
          customerName: value.customerName,
          customerEmail: value.customerEmail,
          customerPhone: value.customerPhone,
          startsAt: value.startsAt,
          endsAt: value.endsAt,
          status,
          metadata: value.metadata,
          staffUserId: value.staffUserId,
          priceCents: price?.priceCents ?? null,
          currency: price?.currency ?? null,
          serviceId: price?.serviceId ?? null,
          serviceVersion: price?.serviceVersion ?? null,
        },
        guard,
        now0,
        entry,
      );
      if (result.ok === false) {
        if (result.reason === "duplicate_request") return "duplicate_request";
        if (result.reason === "calendar_not_found") throw new ChatbotError("Calendar not found", 404);
        if (result.reason === "hold_invalid") {
          throw new ChatbotError("That hold has ended or is for another time. Pick a time again", 409);
        }
        throw new ChatbotError("That time is no longer available", 409);
      }
      return result.record;
    });
    // Zapier, Make and n8n bridges that asked for booking.created get it signed (#359). Never blocks the booking.
    if (!done.replayed) (deps.bridgeEvent ?? emitBridgeEvent)(scope, "booking.created", bookingEventData(done.record));
    return done;
  };

  /** Status change shared by transition(), cancel() and promote(). */
  const changeStatus = async (
    scope: string,
    appointmentId: string,
    to: AppointmentStatus,
    reason: unknown,
    extra: { by?: CancelActor; options?: CancelOptions } = {},
  ): Promise<AppointmentRecord> => {
    const statusReason = validateReason(reason);
    const expectedVersion = assertVersion(extra.options?.expectedVersion);
    const current = await requireAppointment(scope, appointmentId);

    const request = { appointmentId, to, reason: statusReason, by: extra.by ?? null, expectedVersion };
    const done = await withRepeatKey(scope, "cancel", to === "cancelled" ? extra.options : undefined, request, async (entry) => {
      assertTransition(current.status, to);
      let guard: OverlapGuard | null = null;
      if (to === "confirmed") {
        const calendar = await requireCalendar(scope, current.calendarId);
        await requireActiveStaff(scope, current.staffUserId);
        await requireNotAway(scope, calendar, current.staffUserId, current.startsAt, current.endsAt);
        guard = {
          calendarId: calendar.id,
          startsAt: current.startsAt,
          endsAt: current.endsAt,
          bufferMs: calendar.bufferMinutes * MINUTE_MS,
          staffUserId: current.staffUserId,
        };
      }
      const result = await storage.transitionAppointment(
        scope,
        appointmentId,
        { from: current.status, to, reason: statusReason, guard, expectedVersion, cancelledBy: extra.by ?? null, request: entry },
        now(),
      );
      if (result.ok === false) {
        if (result.reason === "duplicate_request") return "duplicate_request";
        if (result.reason === "not_found") throw new ChatbotError("Appointment not found", 404);
        if (result.reason === "visit_review") throw new ChatbotError("Staff must review this booking change. No change was made.", 409);
        if (result.reason === "visit_busy") throw new ChatbotError("The linked visit is being updated. Reload and try again.", 409);
        if (result.reason === "overlap") throw new ChatbotError("That time is no longer available", 409);
        throw new ChatbotError("Appointment status changed, reload and try again", 409);
      }
      return result.record;
    });
    if (!done.replayed) {
      await emit(scope, "appointment.status_changed", {
        ...summarise(done.record),
        previous_status: current.status,
      });
    }
    return done.record;
  };

  const service: BookingService = {
    async createCalendar(companyId, input) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const value: NewCalendar = validateCalendarInput(input);
      return storage.insertCalendar(scope, value, now());
    },

    async holdSlot(companyId, input) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const value = validateHoldInput(input);
      const now0 = now();
      if (value.startsAt.getTime() < now0.getTime()) throw new BookingValidationError(["starts_at must not be in the past"]);
      const calendar = await requireCalendar(scope, value.calendarId);
      requireNotice(calendar, value.startsAt, now0);
      await requireActiveStaff(scope, value.staffUserId);
      await requireWithinHours(scope, calendar, value.staffUserId, value.startsAt, value.endsAt);
      await requireNotAway(scope, calendar, value.staffUserId, value.startsAt, value.endsAt);
      const result = await storage.insertHold(
        scope,
        {
          calendarId: calendar.id,
          staffUserId: value.staffUserId,
          startsAt: value.startsAt,
          endsAt: value.endsAt,
          expiresAt: new Date(now0.getTime() + value.ttlSeconds * 1000),
        },
        now0,
      );
      if ("hold" in result) return result.hold;
      if (result.reason === "hold_capacity") throw new ChatbotError("Too many live temporary reservations", 429);
      if (result.reason === "calendar_not_found") throw new ChatbotError("Calendar not found", 404);
      throw new ChatbotError("That time is no longer available", 409);
    },

    async releaseHold(companyId, holdId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return storage.releaseHold(scope, validateHoldId(holdId), now());
    },

    async updateCalendar(companyId, calendarId, input) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const { calendar, expectedVersion } = validateCalendarUpdate(input);
      const result = await storage.updateCalendar(scope, calendarId, calendar, expectedVersion, now());
      if ("calendar" in result) return result.calendar;
      if (result.reason === "not_found") throw new ChatbotError("Calendar not found", 404);
      throw new ChatbotError("Calendar settings changed, reload and try again", 409);
    },

    async listCalendars(companyId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return storage.listCalendars(scope);
    },

    async getAvailability(companyId, calendarId, query) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const range = validateAvailabilityQuery(query);
      const calendar = await requireCalendar(scope, calendarId);
      const current = now();
      // A service sets the slot length (#630). A different duration_minutes for a fixed service is refused.
      if (range.serviceId !== null) {
        const row = await storage.findService(scope, range.serviceId);
        if (!row) throw new ChatbotError("Service not found", 404);
        if (!row.active) throw new ChatbotError("That service is not available for booking", 422);
        if (range.durationGiven && row.pricingMode === "fixed" && range.durationMinutes !== row.durationMinutes) {
          throw new ChatbotError(`This service takes ${row.durationMinutes} minutes`, 422);
        }
        if (!range.durationGiven) range.durationMinutes = row.durationMinutes;
      }
      await requireActiveStaff(scope, range.staffUserId);
      const durationMs = range.durationMinutes * MINUTE_MS;
      const bufferMs = calendar.bufferMinutes * MINUTE_MS;

      // The slot grid is anchored to the working-hours start, not to the query start or to now. Slots are
      // generated on that grid and then filtered to the requested range, so an unaligned query never shifts
      // the times that are offered.
      // With a staff member, their own hours narrow the calendar's (#630).
      const { windows } = await bookableWindows(scope, calendar, range.staffUserId, range.from, range.to);

      const booked = (
        await storage.listAppointments(scope, calendar.id, {
          from: new Date(range.from.getTime() - bufferMs),
          to: new Date(range.to.getTime() + bufferMs),
        })
      ).filter((a) => a.status === "confirmed");
      // The staff member's bookings on other calendars block their time too (#630), with this calendar's buffer.
      const staffBooked =
        range.staffUserId === null
          ? []
          : (
              await storage.listStaffAppointments(scope, range.staffUserId, {
                from: new Date(range.from.getTime() - bufferMs),
                to: new Date(range.to.getTime() + bufferMs),
              })
            ).filter((a) => a.calendarId !== calendar.id);
      // Their time off blocks slots like a booking, buffer included (#630). It shows as busy, with no reason.
      const away =
        range.staffUserId === null
          ? []
          : await storage.listTimeOff(scope, range.staffUserId, {
              from: new Date(range.from.getTime() - bufferMs),
              to: new Date(range.to.getTime() + bufferMs),
            });
      // Live holds (#630) block slots like a booking. They show as busy with no detail.
      const held = await storage.listLiveHolds(
        scope,
        calendar.id,
        range.staffUserId,
        { from: new Date(range.from.getTime() - bufferMs), to: new Date(range.to.getTime() + bufferMs) },
        current,
      );
      const busy: Interval[] = [
        ...held.map((h) => ({ start: h.startsAt, end: h.endsAt })),
        ...[...booked, ...staffBooked].map((a) => ({ start: a.startsAt, end: a.endsAt })),
        ...away.map((off) => ({ start: off.startsAt, end: off.endsAt })),
      ].sort((x, y) => x.start.getTime() - y.start.getTime());

      // Minimum notice (#630): no slot starts sooner than now plus the calendar's notice.
      const earliest = new Date(current.getTime() + calendar.minNoticeMinutes * MINUTE_MS);
      // With an interval (#630), a long clean can start every 30 minutes instead of only every few hours.
      const stepMs = calendar.slotIntervalMinutes === null ? durationMs : calendar.slotIntervalMinutes * MINUTE_MS;
      const slots = generateSlots(windows, busy, durationMs, bufferMs, earliest, stepMs).filter(
        (s) => s.start.getTime() >= range.from.getTime() && s.end.getTime() <= range.to.getTime(),
      );
      return {
        calendarId: calendar.id,
        timezone: calendar.timezone,
        durationMinutes: range.durationMinutes,
        from: toIso(range.from),
        to: toIso(range.to),
        slots: slots.map((s) => ({ start: toIso(s.start), end: toIso(s.end) })),
        busy: busy.map((b) => ({ start: toIso(b.start), end: toIso(b.end) })),
      };
    },

    async listAppointments(companyId, calendarId, query) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const range = validateRangeQuery(query);
      await requireCalendar(scope, calendarId);
      return storage.listAppointments(scope, calendarId, { from: range.from, to: range.to });
    },

    async book(companyId, input, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const { record, replayed } = await createAppointment(scope, input, "confirmed", options);
      if (replayed) return record;
      await recordBookingConsent(scope, record);
      await emit(scope, "appointment.booked", summarise(record));
      return record;
    },

    async waitlist(companyId, input, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const { record, replayed } = await createAppointment(scope, input, "waitlisted", options);
      if (replayed) return record;
      await emit(scope, "appointment.waitlisted", summarise(record));
      return record;
    },

    async bookSeries(companyId, input, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const now0 = now();
      const series = validateSeriesInput(input);
      const value = series.appointment;
      const done = await withRepeatKey(scope, "series", options, series, async (entry) => {
        if (value.startsAt.getTime() < now0.getTime()) {
          throw new BookingValidationError(["starts_at must not be in the past"]);
        }
        const calendar = await requireCalendar(scope, value.calendarId);
        await requireActiveStaff(scope, value.staffUserId);
        const times = seriesVisitTimes(value.startsAt, value.endsAt, calendar.timezone, SERIES_STEP_DAYS[series.every], series.count);
        // Check every visit and name each one that fails, so the owner can fix them all at once.
        const problems: string[] = [];
        const visits: Array<{ startsAt: Date; endsAt: Date }> = [];
        for (const [i, time] of times.entries()) {
          const label = `visit ${i + 1}`;
          if (time.ok === false) {
            problems.push(`${label} (${time.local.replace("T", " ")}): that local time ${time.reason === "nonexistent" ? "does not exist" : "happens twice"} because of a clock change`);
            continue;
          }
          try {
            requireNotice(calendar, time.startsAt, now0);
            await requireWithinHours(scope, calendar, value.staffUserId, time.startsAt, time.endsAt);
            await requireNotAway(scope, calendar, value.staffUserId, time.startsAt, time.endsAt);
            visits.push(time);
          } catch (err) {
            if (!(err instanceof ChatbotError)) throw err;
            problems.push(`${label} (${toIso(time.startsAt)}): ${err.message}`);
          }
        }
        if (problems.length > 0) throw new BookingValidationError(problems);

        const seriesId = randomUUID();
        const inputs: NewAppointment[] = [];
        for (const [i, visit] of visits.entries()) {
          const price = await priceFromCatalogue(scope, value.serviceId, visit.startsAt, visit.endsAt);
          inputs.push({
            calendarId: calendar.id,
            conversationId: value.conversationId,
            customerName: value.customerName,
            customerEmail: value.customerEmail,
            customerPhone: value.customerPhone,
            startsAt: visit.startsAt,
            endsAt: visit.endsAt,
            status: "confirmed",
            metadata: value.metadata,
            staffUserId: value.staffUserId,
            priceCents: price?.priceCents ?? null,
            currency: price?.currency ?? null,
            serviceId: price?.serviceId ?? null,
            serviceVersion: price?.serviceVersion ?? null,
            seriesId,
            seriesIndex: i + 1,
          });
        }
        const guards: OverlapGuard[] = visits.map((visit) => ({
          calendarId: calendar.id,
          startsAt: visit.startsAt,
          endsAt: visit.endsAt,
          bufferMs: calendar.bufferMinutes * MINUTE_MS,
          staffUserId: value.staffUserId,
        }));
        const result = await storage.insertSeries(scope, inputs, guards, now0, entry);
        if (result.ok === false) {
          if (result.reason === "duplicate_request") return "duplicate_request";
          if (result.reason === "calendar_not_found") throw new ChatbotError("Calendar not found", 404);
          const named = ("positions" in result ? result.positions : []).map((p) => `visit ${p + 1}`);
          throw new ChatbotError(
            named.length > 0
              ? `These visits clash with another booking or time off: ${named.join(", ")}. Nothing was booked`
              : "One of the visits is no longer available. Nothing was booked",
            409,
          );
        }
        return result.records[0]!;
      });
      const seriesId = done.record.seriesId;
      if (seriesId === null) throw new ChatbotError("Duplicate request", 409);
      const appointments = await storage.listSeries(scope, seriesId);
      if (!done.replayed) {
        await recordBookingConsent(scope, done.record);
        for (const record of appointments) {
          (deps.bridgeEvent ?? emitBridgeEvent)(scope, "booking.created", bookingEventData(record));
          await emit(scope, "appointment.booked", summarise(record));
        }
      }
      return { seriesId, appointments };
    },

    async listSeries(companyId, seriesId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const rows = await storage.listSeries(scope, validateSeriesId(seriesId));
      if (rows.length === 0) throw new ChatbotError("Repeating booking not found", 404);
      return rows;
    },

    async cancelSeries(companyId, seriesId, reason, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const id = validateSeriesId(seriesId);
      const by = assertCancelActor(options?.by);
      const fromVisit = options?.fromVisit ?? 1;
      if (!Number.isInteger(fromVisit) || fromVisit < 1 || fromVisit > MAX_SERIES_VISITS) {
        throw new BookingValidationError([`from visit must be a whole number from 1 to ${MAX_SERIES_VISITS}`]);
      }
      validateReason(reason);
      const rows = await storage.listSeries(scope, id);
      if (rows.length === 0) throw new ChatbotError("Repeating booking not found", 404);
      const at = now().getTime();
      const eligible = rows.filter(row => (row.seriesIndex ?? 0) >= fromVisit && row.startsAt.getTime() > at &&
        (row.status === "confirmed" || row.status === "waitlisted"));
      const expected = options?.expectedVisits;
      if (expected !== undefined && (!Array.isArray(expected) || expected.length !== eligible.length ||
          expected.some((visit, i) => !visit || visit.id !== eligible[i]?.id || visit.version !== eligible[i]?.version))) {
        throw new ChatbotError("Repeating booking changed. Reload and review the remaining visits.", 409);
      }
      const cancelled: AppointmentRecord[] = [];
      for (const row of eligible) {
        try {
          if (row.startsAt.getTime() <= now().getTime()) throw new ChatbotError("A visit has started.", 409);
          cancelled.push(await changeStatus(scope, row.id, "cancelled", reason, { by, options: { expectedVersion: row.version } }));
        } catch (err) {
          if (err instanceof ChatbotError && err.status === 409) {
            throw new ChatbotError("Repeating booking changed. Some earlier visits may already be cancelled; reload the series before continuing.", 409);
          }
          throw err;
        }
      }
      return cancelled;
    },

    async transition(companyId, appointmentId, to, reason) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return changeStatus(scope, appointmentId, to, reason, to === "cancelled" ? { by: "owner" } : {});
    },

    async cancel(companyId, appointmentId, reason, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const by = assertCancelActor(options?.by);
      return changeStatus(scope, appointmentId, "cancelled", reason, { by, options });
    },

    async reschedule(companyId, appointmentId, input, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const body = validateRescheduleInput(input);
      const expectedVersion = assertVersion(options?.expectedVersion);
      const current = await requireAppointment(scope, appointmentId);
      const calendar = await requireCalendar(scope, current.calendarId);

      let startsAt: Date;
      let endsAt: Date;
      if (body.kind === "local") {
        startsAt = resolveLocalStart(body.localStart, calendar.timezone);
        endsAt = new Date(startsAt.getTime() + (current.endsAt.getTime() - current.startsAt.getTime()));
      } else {
        startsAt = body.startsAt;
        endsAt = body.endsAt;
      }
      const now0 = now();
      assertReschedulable({ status: current.status, newStart: startsAt, newEnd: endsAt, now: now0 });
      requireNotice(calendar, startsAt, now0);
      // A priced booking keeps its length, so the stored price still matches what is booked (#630).
      if (current.priceCents !== null && endsAt.getTime() - startsAt.getTime() !== current.endsAt.getTime() - current.startsAt.getTime()) {
        throw new ChatbotError("A priced booking keeps its length when it moves. Cancel and book again to change it", 422);
      }
      await requireActiveStaff(scope, current.staffUserId);
      await requireWithinHours(scope, calendar, current.staffUserId, startsAt, endsAt);
      await requireNotAway(scope, calendar, current.staffUserId, startsAt, endsAt);

      const request = { appointmentId, body, expectedVersion };
      const done = await withRepeatKey(scope, "reschedule", options, request, async (entry) => {
        const result = await storage.rescheduleAppointment(
          scope,
          appointmentId,
          {
            expectedStartsAt: current.startsAt,
            startsAt,
            endsAt,
            guard: {
              calendarId: calendar.id,
              startsAt,
              endsAt,
              bufferMs: calendar.bufferMinutes * MINUTE_MS,
              staffUserId: current.staffUserId,
            },
            expectedVersion,
            request: entry,
          },
          now0,
        );
        if (result.ok === false) {
          if (result.reason === "duplicate_request") return "duplicate_request";
          if (result.reason === "not_found") throw new ChatbotError("Appointment not found", 404);
          if (result.reason === "visit_review") throw new ChatbotError("Staff must review this booking change. No change was made.", 409);
          if (result.reason === "visit_busy") throw new ChatbotError("The linked visit is being updated. Reload and try again.", 409);
          if (result.reason === "overlap") throw new ChatbotError("That time is no longer available", 409);
          throw new ChatbotError("Appointment changed, reload and try again", 409);
        }
        return result.record;
      });
      if (done.replayed) return done.record;
      await emit(scope, "appointment.rescheduled", {
        ...summarise(done.record),
        previous_starts_at: toIso(current.startsAt),
        previous_ends_at: toIso(current.endsAt),
      });
      return done.record;
    },

    async promote(companyId, appointmentId) {
      return service.transition(companyId, appointmentId, "confirmed");
    },

    async scheduleReminder(companyId, appointmentId, input) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const current = now();
      const value = validateReminderInput(input, appointmentId);
      const appointment = await requireAppointment(scope, appointmentId);
      if (appointment.status === "cancelled") {
        throw new ChatbotError("Cannot schedule a reminder for a cancelled appointment", 409);
      }
      if (value.sendAt.getTime() <= current.getTime()) {
        throw new ChatbotError("Validation failed: send_at must be in the future", 422);
      }
      if (value.sendAt.getTime() >= appointment.startsAt.getTime()) {
        throw new ChatbotError("Validation failed: send_at must be before the appointment starts", 422);
      }
      const record = await storage.insertReminder(scope, value, current);
      if (!record) throw new ChatbotError("Appointment not found", 404);
      await emit(scope, "reminder.scheduled", {
        appointment_id: appointmentId,
        reminder_id: record.id,
        channel: record.channel,
        send_at: toIso(record.sendAt),
      });
      return record;
    },

    async getStaffHours(companyId, staffUserId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return storage.findStaffHours(scope, validateStaffUserId(staffUserId));
    },

    async setStaffHours(companyId, staffUserId, input, options) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const staff = validateStaffUserId(staffUserId);
      const value = validateStaffHoursInput(input);
      const expectedVersion =
        options?.expectedVersion === undefined || options.expectedVersion === null
          ? undefined
          : assertVersion(options.expectedVersion) ?? undefined;
      await requireActiveStaff(scope, staff);
      const result = await storage.saveStaffHours(scope, staff, value, expectedVersion, now());
      if (result.ok === false) throw new ChatbotError("Staff hours changed, reload and try again", 409);
      return result.record;
    },

    async clearStaffHours(companyId, staffUserId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return storage.deleteStaffHours(scope, validateStaffUserId(staffUserId));
    },

    async listTimeOff(companyId, staffUserId, query) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const staff = validateStaffUserId(staffUserId);
      const range = validateRangeQuery(query, MAX_TIME_OFF_DAYS);
      return storage.listTimeOff(scope, staff, { from: range.from, to: range.to });
    },

    async addTimeOff(companyId, staffUserId, input) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      const staff = validateStaffUserId(staffUserId);
      const value = validateTimeOffInput(input);
      await requireActiveStaff(scope, staff);
      const timeOff = await storage.insertTimeOff(scope, { staffUserId: staff, ...value }, now());
      const overlappingBookings = await storage.listStaffAppointments(scope, staff, {
        from: timeOff.startsAt,
        to: timeOff.endsAt,
      });
      return { timeOff, overlappingBookings };
    },

    async removeTimeOff(companyId, staffUserId, timeOffId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      return storage.deleteTimeOff(scope, validateStaffUserId(staffUserId), validateTimeOffId(timeOffId));
    },

    async listReminders(companyId, appointmentId) {
      const scope = requireCompanyId(companyId);
      ensureEnabled();
      await requireAppointment(scope, appointmentId);
      return storage.listReminders(scope, appointmentId);
    },
  };

  return service;
}

/** "90 minutes", "2 hours", "1 day": the notice as a person would say it. */
function describeMinutes(minutes: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (minutes % 1440 === 0) return plural(minutes / 1440, "day");
  if (minutes % 60 === 0) return plural(minutes / 60, "hour");
  return plural(minutes, "minute");
}
