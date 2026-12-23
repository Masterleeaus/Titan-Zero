/**
 * Input validation for booking calls. Every object is checked for unknown keys, so a companyId or a
 * status smuggled into a payload is rejected rather than trusted. The PHP models used $guarded = [],
 * which allowed mass assignment of any column; this port has no such path.
 */
import { ChatbotError } from "../chatbot-scope.ts";
import { MAX_RANGE_DAYS, parseTimeOfDay, isValidTimezone } from "./availability.ts";
import {
  REMINDER_CHANNELS,
  WEEKDAYS,
  type DayBreak,
  type NewCalendar,
  type NewReminder,
  type NewStaffHours,
  type ReminderChannel,
  type WeeklyAvailability,
} from "./types.ts";

export class BookingValidationError extends ChatbotError {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Validation failed: ${issues.join("; ")}`, 422);
    this.name = "BookingValidationError";
    this.issues = issues;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Same characters as a users.id or an actor name. Keeps odd input out of the query. */
const STAFF_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_RE = /^\+[1-9]\d{1,14}$/;
const MAX_METADATA_BYTES = 4096;
const MIN_DURATION_MINUTES = 5;
const MAX_DURATION_MINUTES = 480;
const DEFAULT_DURATION_MINUTES = 30;
const MAX_BUFFER_MINUTES = 240;
/** Up to 30 days of minimum booking notice (#630); same limit as the 0086 check. */
export const MAX_MIN_NOTICE_MINUTES = 43200;
/** Start times may step by 5 to 240 minutes (#630); same limits as the 0086 check. */
export const MIN_SLOT_INTERVAL_MINUTES = 5;
export const MAX_SLOT_INTERVAL_MINUTES = 240;

export interface AppointmentInput {
  calendarId: string;
  conversationId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  startsAt: Date;
  endsAt: Date;
  metadata: Record<string, unknown> | null;
  /** business_services.id (#630). The price comes from this row on the server; the caller never sends one. */
  serviceId: string | null;
  /** users.id of the staff member the booking is with (#630). */
  staffUserId: string | null;
  /** A live hold on exactly this time, which the booking takes over and releases (#630). */
  holdId?: string | null;
}

/** A hold request (#630): the same calendar, staff and time fields as a booking, plus how long to hold. */
export interface HoldInput {
  calendarId: string;
  staffUserId: string | null;
  startsAt: Date;
  endsAt: Date;
  ttlSeconds: number;
}

/** A hold lasts 60 to 1800 seconds (the 0052 check), 10 minutes unless the caller asks otherwise. */
export const MIN_HOLD_SECONDS = 60;
export const MAX_HOLD_SECONDS = 1800;
export const DEFAULT_HOLD_SECONDS = 600;

export interface RangeQuery {
  from: Date;
  to: Date;
  durationMinutes: number;
}

type Obj = Record<string, unknown>;

function asObject(value: unknown, issues: string[], label: string): Obj | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    issues.push(`${label} must be an object`);
    return null;
  }
  return value as Obj;
}

function rejectUnknownKeys(obj: Obj, allowed: readonly string[], issues: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) issues.push(`unknown field "${key}"`);
  }
}

function readText(obj: Obj, key: string, max: number, issues: string[], required: boolean): string | null {
  const raw = obj[key];
  if (raw === undefined || raw === null || raw === "") {
    if (required) issues.push(`${key} is required`);
    return null;
  }
  if (typeof raw !== "string") {
    issues.push(`${key} must be a string`);
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (required) issues.push(`${key} is required`);
    return null;
  }
  if (trimmed.length > max) {
    issues.push(`${key} must be at most ${max} characters`);
    return null;
  }
  return trimmed;
}

function readInstant(obj: Obj, key: string, issues: string[]): Date | null {
  const raw = obj[key];
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    issues.push(`${key} must be ISO 8601 with an offset or Z`);
    return null;
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    issues.push(`${key} is not a valid date`);
    return null;
  }
  return date;
}

function readMinutes(obj: Obj, key: string, min: number, max: number, fallback: number, issues: string[]): number {
  const raw = obj[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    issues.push(`${key} must be an integer from ${min} to ${max}`);
    return fallback;
  }
  return raw;
}

function readContactEmail(obj: Obj, issues: string[]): string | null {
  const email = readText(obj, "customer_email", 254, issues, false);
  if (email !== null && !EMAIL_RE.test(email)) issues.push("customer_email is not a valid email");
  return email;
}

function readContactPhone(obj: Obj, issues: string[]): string | null {
  const phone = readText(obj, "customer_phone", 16, issues, false);
  if (phone !== null && !E164_RE.test(phone)) issues.push("customer_phone must be E.164 (for example +61400000000)");
  return phone;
}

function readMetadata(obj: Obj, issues: string[]): Record<string, unknown> | null {
  const raw = obj.metadata;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    issues.push("metadata must be an object");
    return null;
  }
  const serialised = JSON.stringify(raw);
  if (Buffer.byteLength(serialised, "utf8") > MAX_METADATA_BYTES) {
    issues.push(`metadata must be at most ${MAX_METADATA_BYTES} bytes`);
    return null;
  }
  return raw as Record<string, unknown>;
}

function validateWeeklyAvailability(raw: unknown, issues: string[]): WeeklyAvailability | null {
  if (raw === undefined || raw === null) return null;
  const obj = asObject(raw, issues, "availability");
  if (!obj) return null;
  rejectUnknownKeys(obj, WEEKDAYS, issues);
  const out: WeeklyAvailability = {};
  for (const day of WEEKDAYS) {
    const entry = obj[day];
    if (entry === undefined) continue;
    const dayObj = asObject(entry, issues, `availability.${day}`);
    if (!dayObj) continue;
    rejectUnknownKeys(dayObj, ["enabled", "start", "end", "breaks"], issues);
    if (typeof dayObj.enabled !== "boolean") {
      issues.push(`availability.${day}.enabled must be a boolean`);
      continue;
    }
    const start = parseTimeOfDay(dayObj.start);
    const end = parseTimeOfDay(dayObj.end);
    if (!start || !end) {
      issues.push(`availability.${day} start and end must be HH:MM`);
      continue;
    }
    if (dayObj.enabled && start.hour * 60 + start.minute >= end.hour * 60 + end.minute) {
      issues.push(`availability.${day} end must be after start`);
      continue;
    }
    const breaks = validateDayBreaks(dayObj.breaks, day, start, end, dayObj.enabled, issues);
    if (breaks === false) continue;
    out[day] = { enabled: dayObj.enabled, start: dayObj.start as string, end: dayObj.end as string };
    if (breaks.length > 0) out[day]!.breaks = breaks;
  }
  return out;
}

/** At most this many breaks per day (#630). Enough for morning tea, lunch and afternoon tea plus one more. */
export const MAX_BREAKS_PER_DAY = 4;

/**
 * Breaks inside one day's hours (#630, Scheduled BreakWindow). Each is HH:MM to HH:MM, end after start. On an enabled
 * day each must sit inside the day's hours and no two may overlap; on a disabled day they are kept but never used.
 * Returns the breaks sorted by start, or false after pushing an issue.
 */
function validateDayBreaks(
  raw: unknown,
  day: string,
  dayStart: { hour: number; minute: number },
  dayEnd: { hour: number; minute: number },
  enabled: boolean,
  issues: string[],
): DayBreak[] | false {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    issues.push(`availability.${day}.breaks must be a list`);
    return false;
  }
  if (raw.length > MAX_BREAKS_PER_DAY) {
    issues.push(`availability.${day}.breaks may hold at most ${MAX_BREAKS_PER_DAY} breaks`);
    return false;
  }
  const minutes = (t: { hour: number; minute: number }) => t.hour * 60 + t.minute;
  const parsed: { start: string; end: string; from: number; to: number }[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = asObject(raw[i], issues, `availability.${day}.breaks[${i}]`);
    if (!entry) return false;
    const before = issues.length;
    rejectUnknownKeys(entry, ["start", "end"], issues);
    if (issues.length > before) return false;
    const start = parseTimeOfDay(entry.start);
    const end = parseTimeOfDay(entry.end);
    if (!start || !end) {
      issues.push(`availability.${day}.breaks[${i}] start and end must be HH:MM`);
      return false;
    }
    if (minutes(start) >= minutes(end)) {
      issues.push(`availability.${day}.breaks[${i}] end must be after start`);
      return false;
    }
    if (enabled && (minutes(start) < minutes(dayStart) || minutes(end) > minutes(dayEnd))) {
      issues.push(`availability.${day}.breaks[${i}] must be inside the day's hours`);
      return false;
    }
    parsed.push({ start: entry.start as string, end: entry.end as string, from: minutes(start), to: minutes(end) });
  }
  parsed.sort((a, b) => a.from - b.from);
  for (let i = 1; i < parsed.length; i += 1) {
    if (enabled && parsed[i].from < parsed[i - 1].to) {
      issues.push(`availability.${day}.breaks must not overlap`);
      return false;
    }
  }
  return parsed.map(({ start, end }) => ({ start, end }));
}

function throwIfIssues(issues: string[]): void {
  if (issues.length > 0) throw new BookingValidationError(issues);
}

export function validateCalendarInput(input: unknown): NewCalendar {
  const issues: string[] = [];
  const obj = asObject(input, issues, "calendar");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(
    body,
    ["name", "timezone", "availability", "buffer_minutes", "min_notice_minutes", "slot_interval_minutes"],
    issues,
  );
  const calendar = readCalendarFields(body, issues);
  throwIfIssues(issues);
  return calendar;
}

function readCalendarFields(body: Obj, issues: string[]): NewCalendar {
  const name = readText(body, "name", 255, issues, true) ?? "";
  const timezone = readText(body, "timezone", 64, issues, true) ?? "";
  if (timezone && !isValidTimezone(timezone)) issues.push("timezone must be an IANA timezone");
  const availability = validateWeeklyAvailability(body.availability, issues);
  const bufferMinutes = readMinutes(body, "buffer_minutes", 0, MAX_BUFFER_MINUTES, 0, issues);
  const minNoticeMinutes = readMinutes(body, "min_notice_minutes", 0, MAX_MIN_NOTICE_MINUTES, 0, issues);
  let slotIntervalMinutes: number | null = null;
  if (body.slot_interval_minutes !== undefined && body.slot_interval_minutes !== null) {
    slotIntervalMinutes = readMinutes(
      body,
      "slot_interval_minutes",
      MIN_SLOT_INTERVAL_MINUTES,
      MAX_SLOT_INTERVAL_MINUTES,
      MIN_SLOT_INTERVAL_MINUTES,
      issues,
    );
  }
  return { name, timezone, availability, bufferMinutes, minNoticeMinutes, slotIntervalMinutes };
}

/**
 * An owner's edit of a calendar's settings (#630). The whole set is sent, as on create, plus the version the owner
 * last read, so an edit made from an old screen is refused rather than silently overwriting a newer one.
 */
export function validateCalendarUpdate(input: unknown): { calendar: NewCalendar; expectedVersion: number } {
  const issues: string[] = [];
  const obj = asObject(input, issues, "calendar");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(
    body,
    [
      "name",
      "timezone",
      "availability",
      "buffer_minutes",
      "min_notice_minutes",
      "slot_interval_minutes",
      "expected_version",
    ],
    issues,
  );
  const calendar = readCalendarFields(body, issues);
  const expected = body.expected_version;
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1 || expected > 2147483646) {
    issues.push("expected_version must be the calendar version you last read");
  }
  throwIfIssues(issues);
  return { calendar, expectedVersion: expected as number };
}

/** A null clock is for immutable replay fingerprint normalization only. The caller must enforce time before any new write. */
export function validateAppointmentInput(input: unknown, now: Date | null): AppointmentInput {
  const issues: string[] = [];
  const obj = asObject(input, issues, "appointment");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(
    body,
    [
      "calendar_id",
      "conversation_id",
      "customer_name",
      "customer_email",
      "customer_phone",
      "starts_at",
      "ends_at",
      "metadata",
      "service_id",
      "staff_user_id",
      "hold_id",
    ],
    issues,
  );
  const calendarId = readText(body, "calendar_id", 64, issues, true) ?? "";
  const conversationId = readText(body, "conversation_id", 64, issues, false);
  const customerName = readText(body, "customer_name", 255, issues, true) ?? "";
  const customerEmail = readContactEmail(body, issues);
  const customerPhone = readContactPhone(body, issues);
  if (customerEmail === null && customerPhone === null) {
    issues.push("customer_email or customer_phone is required so the business can confirm the booking");
  }
  const startsAt = readInstant(body, "starts_at", issues);
  const endsAt = readInstant(body, "ends_at", issues);
  if (startsAt && endsAt) {
    const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
    if (minutes <= 0) issues.push("ends_at must be after starts_at");
    else if (minutes < MIN_DURATION_MINUTES || minutes > MAX_DURATION_MINUTES) {
      issues.push(`appointment length must be ${MIN_DURATION_MINUTES} to ${MAX_DURATION_MINUTES} minutes`);
    }
  }
  if (now !== null && startsAt && startsAt.getTime() < now.getTime()) issues.push("starts_at must not be in the past");
  const metadata = readMetadata(body, issues);
  const serviceId = readText(body, "service_id", 36, issues, false);
  if (serviceId !== null && !UUID_RE.test(serviceId)) issues.push("service_id must be a UUID");
  const staffUserId = readText(body, "staff_user_id", 128, issues, false);
  if (staffUserId !== null && !STAFF_ID_RE.test(staffUserId)) issues.push("staff_user_id is not a valid id");
  const holdId = readText(body, "hold_id", 64, issues, false);
  if (holdId !== null && !UUID_RE.test(holdId)) issues.push("hold_id must be a UUID");
  throwIfIssues(issues);
  return {
    ...(holdId === null ? {} : { holdId: holdId.toLowerCase() }),
    serviceId: serviceId === null ? null : serviceId.toLowerCase(),
    staffUserId,
    calendarId,
    conversationId,
    customerName,
    customerEmail,
    customerPhone,
    startsAt: startsAt as Date,
    endsAt: endsAt as Date,
    metadata,
  };
}

export type RescheduleInput =
  | { kind: "instants"; startsAt: Date; endsAt: Date }
  | { kind: "local"; localStart: string };

/**
 * Body of a reschedule (#630). Either starts_at and ends_at (ISO 8601 with an offset), or local_start
 * ("YYYY-MM-DDTHH:MM" in the calendar's timezone), which keeps the booking's length. Not both.
 */
export function validateRescheduleInput(input: unknown): RescheduleInput {
  const issues: string[] = [];
  const obj = asObject(input, issues, "reschedule");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["starts_at", "ends_at", "local_start"], issues);
  const hasInstants = body.starts_at !== undefined || body.ends_at !== undefined;
  const hasLocal = body.local_start !== undefined;
  if (hasInstants && hasLocal) issues.push("send either starts_at and ends_at, or local_start, not both");
  if (!hasInstants && !hasLocal) issues.push("starts_at and ends_at, or local_start, is required");
  throwIfIssues(issues);
  if (hasLocal) {
    if (typeof body.local_start !== "string") issues.push("local_start must be a string");
    throwIfIssues(issues);
    return { kind: "local", localStart: body.local_start as string };
  }
  const startsAt = readInstant(body, "starts_at", issues);
  const endsAt = readInstant(body, "ends_at", issues);
  if (startsAt && endsAt) {
    const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
    if (minutes <= 0) issues.push("ends_at must be after starts_at");
    else if (minutes < MIN_DURATION_MINUTES || minutes > MAX_DURATION_MINUTES) {
      issues.push(`appointment length must be ${MIN_DURATION_MINUTES} to ${MAX_DURATION_MINUTES} minutes`);
    }
  }
  throwIfIssues(issues);
  return { kind: "instants", startsAt: startsAt as Date, endsAt: endsAt as Date };
}

export interface AvailabilityQuery extends RangeQuery {
  /** Free time of this staff member across every calendar of the company (#630). */
  staffUserId: string | null;
  /** Slot length from this catalogue service (#630). */
  serviceId: string | null;
  /** True when the caller sent duration_minutes, so a service length can be checked against it. */
  durationGiven: boolean;
}

/** Availability query (#630): the range query plus optional staff_user_id and service_id. */
export function validateAvailabilityQuery(input: unknown): AvailabilityQuery {
  const issues: string[] = [];
  const obj = asObject(input, issues, "query");
  if (!obj) throwIfIssues(issues);
  const body = { ...(obj as Obj) };
  const staffUserId = readText(body, "staff_user_id", 128, issues, false);
  if (staffUserId !== null && !STAFF_ID_RE.test(staffUserId)) issues.push("staff_user_id is not a valid id");
  const serviceId = readText(body, "service_id", 36, issues, false);
  if (serviceId !== null && !UUID_RE.test(serviceId)) issues.push("service_id must be a UUID");
  throwIfIssues(issues);
  const durationGiven = body.duration_minutes !== undefined && body.duration_minutes !== null;
  delete body.staff_user_id;
  delete body.service_id;
  const range = validateRangeQuery(body);
  return { ...range, staffUserId, serviceId: serviceId === null ? null : serviceId.toLowerCase(), durationGiven };
}

export function validateRangeQuery(input: unknown, maxDays = MAX_RANGE_DAYS): RangeQuery {
  const issues: string[] = [];
  const obj = asObject(input, issues, "query");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["from", "to", "duration_minutes"], issues);
  const from = readInstant(body, "from", issues);
  const to = readInstant(body, "to", issues);
  const durationMinutes = readMinutes(
    body,
    "duration_minutes",
    MIN_DURATION_MINUTES,
    MAX_DURATION_MINUTES,
    DEFAULT_DURATION_MINUTES,
    issues,
  );
  if (from && to) {
    const spanMs = to.getTime() - from.getTime();
    if (spanMs <= 0) issues.push("to must be after from");
    else if (spanMs > maxDays * 24 * 60 * 60 * 1000) issues.push(`range must be at most ${maxDays} days`);
  }
  throwIfIssues(issues);
  return { from: from as Date, to: to as Date, durationMinutes };
}

export function validateReminderInput(input: unknown, appointmentId: string): NewReminder {
  const issues: string[] = [];
  const obj = asObject(input, issues, "reminder");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["channel", "send_at"], issues);
  const channel = body.channel;
  if (typeof channel !== "string" || !(REMINDER_CHANNELS as readonly string[]).includes(channel)) {
    issues.push(`channel must be one of ${REMINDER_CHANNELS.join(", ")}`);
  }
  const sendAt = readInstant(body, "send_at", issues);
  throwIfIssues(issues);
  return { appointmentId, channel: channel as ReminderChannel, sendAt: sendAt as Date };
}

/** Free-text reason for a status change. Optional, at most 500 characters. */
export function validateReason(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > 500) {
    throw new BookingValidationError(["reason must be a string of at most 500 characters"]);
  }
  return value.trim();
}

/** A staff member's users.id (#630), as in an availability query. */
export function validateStaffUserId(value: unknown): string {
  if (typeof value !== "string" || !STAFF_ID_RE.test(value)) {
    throw new BookingValidationError(["staff_user_id is not a valid id"]);
  }
  return value;
}

/** Id of one time off entry (#630). */
export function validateTimeOffId(value: unknown): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new BookingValidationError(["time off id must be a UUID"]);
  }
  return value.toLowerCase();
}

/**
 * A staff member's weekly hours (#630, migration 0055): a timezone and the same weekly JSON a calendar takes. Both are
 * required. A day left out, or switched off, offers no time with that person.
 */
export function validateStaffHoursInput(input: unknown): NewStaffHours {
  const issues: string[] = [];
  const obj = asObject(input, issues, "staff hours");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["timezone", "availability"], issues);
  const timezone = readText(body, "timezone", 64, issues, true) ?? "";
  if (timezone && !isValidTimezone(timezone)) issues.push("timezone must be an IANA timezone");
  if (body.availability === undefined || body.availability === null) issues.push("availability is required");
  const availability = validateWeeklyAvailability(body.availability, issues);
  throwIfIssues(issues);
  return { timezone, availability: availability ?? {} };
}

export const MAX_TIME_OFF_DAYS = 366;

export interface TimeOffInput {
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
}

/** One time off entry (#630): starts_at and ends_at as ISO instants, at most a year apart, and an optional reason. */
export function validateTimeOffInput(input: unknown): TimeOffInput {
  const issues: string[] = [];
  const obj = asObject(input, issues, "time off");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["starts_at", "ends_at", "reason"], issues);
  const startsAt = readInstant(body, "starts_at", issues);
  const endsAt = readInstant(body, "ends_at", issues);
  if (startsAt && endsAt) {
    const spanMs = endsAt.getTime() - startsAt.getTime();
    if (spanMs <= 0) issues.push("ends_at must be after starts_at");
    else if (spanMs > MAX_TIME_OFF_DAYS * 24 * 60 * 60 * 1000) issues.push(`time off must be at most ${MAX_TIME_OFF_DAYS} days`);
  }
  throwIfIssues(issues);
  return { startsAt: startsAt as Date, endsAt: endsAt as Date, reason: validateReason(body.reason) };
}

/** A request to hold a time while a customer finishes booking (#630). */
export function validateHoldInput(input: unknown): HoldInput {
  const issues: string[] = [];
  const obj = asObject(input, issues, "hold");
  if (!obj) throwIfIssues(issues);
  const body = obj as Obj;
  rejectUnknownKeys(body, ["calendar_id", "staff_user_id", "starts_at", "ends_at", "ttl_seconds"], issues);
  const calendarId = readText(body, "calendar_id", 64, issues, true) ?? "";
  const staffUserId = readText(body, "staff_user_id", 128, issues, false);
  if (staffUserId !== null && !STAFF_ID_RE.test(staffUserId)) issues.push("staff_user_id is not a valid id");
  const startsAt = readInstant(body, "starts_at", issues);
  const endsAt = readInstant(body, "ends_at", issues);
  if (startsAt && endsAt) {
    const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
    if (minutes <= 0) issues.push("ends_at must be after starts_at");
    else if (minutes < MIN_DURATION_MINUTES || minutes > MAX_DURATION_MINUTES) {
      issues.push(`appointment length must be ${MIN_DURATION_MINUTES} to ${MAX_DURATION_MINUTES} minutes`);
    }
  }
  const ttlSeconds = readMinutes(body, "ttl_seconds", MIN_HOLD_SECONDS, MAX_HOLD_SECONDS, DEFAULT_HOLD_SECONDS, issues);
  throwIfIssues(issues);
  return { calendarId, staffUserId, startsAt: startsAt as Date, endsAt: endsAt as Date, ttlSeconds };
}

/** A hold id from a path or a body (#630). */
export function validateHoldId(value: unknown): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new BookingValidationError(["hold id must be a UUID"]);
  return value.toLowerCase();
}

/** How often a repeating booking comes round (#706, booking side), in days. */
export const SERIES_STEP_DAYS = { week: 7, fortnight: 14, four_weeks: 28 } as const;
export type SeriesEvery = keyof typeof SERIES_STEP_DAYS;
export const MIN_SERIES_VISITS = 2;
export const MAX_SERIES_VISITS = 26;
/** The last visit starts at most this many days after the first, like a move (#630). */
export const MAX_SERIES_SPAN_DAYS = 364;

export interface SeriesInput {
  appointment: AppointmentInput;
  every: SeriesEvery;
  count: number;
}

/**
 * Body of a repeating booking (#706): an ordinary booking body for the first visit, plus repeat_every (week,
 * fortnight or four_weeks) and repeat_count (2 to 26 visits, the first included). The last visit must start within
 * 364 days of the first.
 */
export function validateSeriesInput(input: unknown): SeriesInput {
  const issues: string[] = [];
  const obj = asObject(input, issues, "series");
  if (!obj) throwIfIssues(issues);
  const { repeat_every: every, repeat_count: count, ...rest } = obj as Obj;
  if (Object.hasOwn(rest, "hold_id")) issues.push("a repeating booking cannot consume or override a single slot hold");
  if (typeof every !== "string" || !Object.hasOwn(SERIES_STEP_DAYS, every)) {
    issues.push("repeat_every must be week, fortnight or four_weeks");
  }
  if (typeof count !== "number" || !Number.isInteger(count) || count < MIN_SERIES_VISITS || count > MAX_SERIES_VISITS) {
    issues.push(`repeat_count must be a whole number from ${MIN_SERIES_VISITS} to ${MAX_SERIES_VISITS}`);
  }
  throwIfIssues(issues);
  const step = SERIES_STEP_DAYS[every as SeriesEvery];
  if (((count as number) - 1) * step > MAX_SERIES_SPAN_DAYS) {
    issues.push(`the last visit must start within ${MAX_SERIES_SPAN_DAYS} days of the first; book fewer visits`);
  }
  throwIfIssues(issues);
  return { appointment: validateAppointmentInput(rest, null), every: every as SeriesEvery, count: count as number };
}

/** A series id from a path or body: the UUID a repeating booking was given (#706). */
export function validateSeriesId(value: unknown): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new BookingValidationError(["series id must be a UUID"]);
  return value.toLowerCase();
}
