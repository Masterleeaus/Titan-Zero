/**
 * availability.read on canonical booking availability (#489).
 *
 * The legacy handler (group 00) reads configured business_hours only and does not subtract booked time. This one
 * asks the booking service for the free slots of one calendar on one calendar-local day: the calendar's working
 * hours, minus confirmed bookings, live temporary holds and the calendar's buffer, with a service's length when one is given. That is the
 * same answer the booking API gives (#630), so an agent and the booking page never disagree.
 *
 * Each call runs inside the binding, which in production is one withTenant transaction on the restricted desk_app
 * role. The tool only reads: it never books, holds or changes anything. Staff-specific availability is left out on
 * purpose; the booking service checks a staff member inside its own transaction, which a tenant read must not open.
 */
import { requireCompanyId } from '../../services/ai-runtime/company.ts';
import type { CompanyId } from '../../services/ai-runtime/types.ts';
import { wallPartsOf, zonedWallTimeToInstant } from '../../modules/chatbot/bookings/availability.ts';
import type { ToolDefinition, ToolSchema } from '../runtime/tool-registry.ts';

export const AVAILABILITY_TOOL_ID = 'availability.read';
/** A day of 5-minute slots is 288; an agent never needs more than this to check or offer a time. */
export const AVAILABILITY_MAX_SLOTS = 96;
/** Calendars listed when the company has several and none was named. */
export const AVAILABILITY_MAX_CALENDARS = 20;
const AVAILABILITY_TIMEOUT_MS = 10_000;

/** The two booking-service reads this tool needs, as BookingService declares them. */
export interface AvailabilityService {
  listCalendars(companyId: string): Promise<ReadonlyArray<{ id: string; name: string; timezone: string }>>;
  getAvailability(
    companyId: string,
    calendarId: string,
    query: unknown,
  ): Promise<{
    calendarId: string;
    timezone: string;
    durationMinutes: number;
    slots: ReadonlyArray<{ start: string; end: string }>;
    busy: ReadonlyArray<{ start: string; end: string }>;
  }>;
}

/** Runs the work with a booking service scoped to one company, for one call. */
export interface AvailabilityBinding {
  run<T>(companyId: CompanyId, work: (service: AvailabilityService) => Promise<T>): Promise<T>;
}

export const AVAILABILITY_SCHEMA: ToolSchema = Object.freeze({
  date: { type: 'string', required: true },
  calendarId: { type: 'string' },
  serviceId: { type: 'string' },
  durationMinutes: { type: 'number' },
});

const KEYS = new Set(['date', 'calendarId', 'serviceId', 'durationMinutes']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CALENDAR_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AvailabilityArgs {
  year: number;
  month: number;
  day: number;
  date: string;
  calendarId: string | null;
  serviceId: string | null;
  durationMinutes: number | null;
}

/** Field names only in errors; values are never echoed back. */
export function parseAvailabilityArgs(params: Record<string, unknown>): AvailabilityArgs {
  const unknown = Object.keys(params).filter((key) => !KEYS.has(key));
  if (unknown.length > 0) throw new Error(`Unknown availability field: ${unknown.sort().join(', ')}`);
  const date = params.date;
  const match = typeof date === 'string' ? DATE_RE.exec(date) : null;
  if (match === null) throw new Error('Invalid availability date: use YYYY-MM-DD');
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error('Invalid availability date: use YYYY-MM-DD');
  }
  const rawCalendar = params.calendarId;
  let calendarId: string | null = null;
  if (rawCalendar !== undefined) {
    if (typeof rawCalendar !== 'string' || !CALENDAR_ID_RE.test(rawCalendar)) throw new Error('Invalid availability calendarId');
    calendarId = rawCalendar;
  }
  const rawService = params.serviceId;
  let serviceId: string | null = null;
  if (rawService !== undefined) {
    if (typeof rawService !== 'string' || !UUID_RE.test(rawService)) throw new Error('Invalid availability serviceId: use the service id');
    serviceId = rawService.toLowerCase();
  }
  const rawDuration = params.durationMinutes;
  let durationMinutes: number | null = null;
  if (rawDuration !== undefined) {
    if (typeof rawDuration !== 'number' || !Number.isInteger(rawDuration) || rawDuration < 5 || rawDuration > 480) {
      throw new Error('Invalid availability durationMinutes: use 5 to 480');
    }
    durationMinutes = rawDuration;
  }
  return {
    year,
    month,
    day,
    date: date as string,
    calendarId,
    serviceId,
    durationMinutes,
  };
}

const two = (n: number): string => String(n).padStart(2, '0');
const localTime = (iso: string, timezone: string): string => {
  const parts = wallPartsOf(new Date(iso), timezone);
  return `${two(parts.hour)}:${two(parts.minute)}`;
};

/** The calendar-local day as an instant range: local midnight to the next local midnight. */
export function localDayRange(args: Pick<AvailabilityArgs, 'year' | 'month' | 'day'>, timezone: string): { from: string; to: string } {
  const next = new Date(Date.UTC(args.year, args.month - 1, args.day + 1));
  const from = zonedWallTimeToInstant(args.year, args.month, args.day, 0, 0, timezone);
  const to = zonedWallTimeToInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, timezone);
  return { from: from.toISOString(), to: to.toISOString() };
}

export async function readCanonicalAvailability(service: AvailabilityService, companyId: CompanyId, args: AvailabilityArgs) {
  const calendars = await service.listCalendars(companyId);
  let calendar = calendars.find((c) => c.id === args.calendarId);
  if (args.calendarId !== null && calendar === undefined) throw new Error('Calendar not found');
  if (calendar === undefined) {
    if (calendars.length === 0) return { date: args.date, calendars: [], note: 'this business has no booking calendar' };
    if (calendars.length > 1) {
      return {
        date: args.date,
        calendarChoiceNeeded: true,
        calendars: calendars.slice(0, AVAILABILITY_MAX_CALENDARS).map((c) => ({ id: c.id, name: c.name })),
        note: 'several booking calendars: call again with calendarId',
      };
    }
    calendar = calendars[0];
  }
  const range = localDayRange(args, calendar.timezone);
  const query: Record<string, unknown> = { from: range.from, to: range.to };
  if (args.serviceId !== null) query.service_id = args.serviceId;
  if (args.durationMinutes !== null) query.duration_minutes = args.durationMinutes;
  const result = await service.getAvailability(companyId, calendar.id, query);
  if (result.calendarId !== calendar.id) throw new Error('Availability came back for another calendar');
  const kept = result.slots.slice(0, AVAILABILITY_MAX_SLOTS);
  return {
    date: args.date,
    calendarId: calendar.id,
    calendarName: calendar.name,
    timezone: result.timezone,
    durationMinutes: result.durationMinutes,
    // Customer details never come back from the booking service; busy time is a count only here.
    slots: kept.map((s) => ({ start: s.start, end: s.end, localStart: localTime(s.start, result.timezone), localEnd: localTime(s.end, result.timezone) })),
    count: kept.length,
    truncated: result.slots.length > kept.length,
    busyCount: result.busy.length,
    note: 'free slots: working hours minus confirmed bookings, live temporary holds and the calendar buffer',
  };
}

/** The canonical availability.read definition, replacing the legacy group 00 handler when a binding is given. */
export function canonicalAvailabilityDefinition(binding: AvailabilityBinding): ToolDefinition {
  return {
    id: AVAILABILITY_TOOL_ID,
    risk: 'low',
    access: 'read',
    schema: AVAILABILITY_SCHEMA,
    timeoutMs: AVAILABILITY_TIMEOUT_MS,
    async handler(params, context) {
      const companyId = requireCompanyId(context.companyId);
      const args = parseAvailabilityArgs(params);
      return binding.run(companyId, (service) => readCanonicalAvailability(service, companyId, args));
    },
  };
}
