/** /api/v1 bookings (#1407 plan item 6, slice 1). A thin adapter over the canonical booking service that the
 * booking screens, the website widget and Front Desk already use (#630, #196 PR 1310): the same storage, slot,
 * price, staff, notice and repeat-request checks. Nothing here adds a booking rule.
 *
 * The service runs inside the request's own tenant transaction on the restricted desk_app role. Its internal
 * transactions become savepoints, so a failure later in the request rolls the booking back with everything else,
 * and booking notifications go out only after the commit (onCommit).
 *
 * The routes follow the CHATBOT_BOOKINGS_ENABLED switch, as the booking screens do: while it is off they answer
 * 503 BOOKINGS_UNAVAILABLE and touch nothing. Holds, repeating cleans, booking settings, and the quote and
 * customer handoff stay on their current routes for now. */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { emitBridgeEvent } from '../../../connectors/bridge/event-bus.ts';
import { ChatbotError } from '../../../modules/chatbot/chatbot-scope.ts';
import { createBookingService, type BookingService } from '../../../modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { isBookingsEnabled } from '../../../modules/chatbot/bookings/flags.ts';
import { APPOINTMENT_STATUSES, CANCEL_ACTORS, type AppointmentRecord, type CalendarRecord } from '../../../modules/chatbot/bookings/types.ts';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';
import { listQuery, pageOf, readPage, uuid, type V1Input, type V1Route } from '../kernel.ts';

type StorageDb = Parameters<typeof createDrizzleBookingStorage>[0]['db'];
type Storage = ReturnType<typeof createDrizzleBookingStorage>;

const instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, 'ISO 8601 with an offset or Z');
const staffId = z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/);
const version = z.number().int().min(1).max(2147483647);
const minutes = z.string().regex(/^[1-9][0-9]{0,3}$/);
const timestamp = z.string();

const calendarId = z.object({ calendarId: uuid }).strict();
const bookingId = z.object({ bookingId: uuid }).strict();
const range = { from: instant, to: instant };

export const calendarRecord = z.object({
  id: z.string().uuid(), companyId: z.string().uuid(), name: z.string(), timezone: z.string(),
  availability: z.record(z.string(), z.unknown()).nullable(), bufferMinutes: z.number().int(), minNoticeMinutes: z.number().int(),
  slotIntervalMinutes: z.number().int().nullable(), version: z.number().int(), createdAt: timestamp, updatedAt: timestamp,
});
export const bookingRecord = z.object({
  id: z.string().uuid(), companyId: z.string().uuid(), calendarId: z.string().uuid(),
  customerName: z.string(), customerEmail: z.string().nullable(), customerPhone: z.string().nullable(),
  startsAt: timestamp, endsAt: timestamp, status: z.enum(APPOINTMENT_STATUSES), statusReason: z.string().nullable(),
  cancelledBy: z.enum(CANCEL_ACTORS).nullable(), cancelledAt: timestamp.nullable(),
  staffUserId: z.string().nullable(), serviceId: z.string().uuid().nullable(), serviceVersion: z.number().int().nullable(),
  priceCents: z.number().int().nullable(), currency: z.string().nullable(),
  seriesId: z.string().uuid().nullable(), seriesIndex: z.number().int().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(), version: z.number().int(), createdAt: timestamp, updatedAt: timestamp,
});
const slot = z.object({ start: timestamp, end: timestamp });
export const availabilityRecord = z.object({
  calendarId: z.string().uuid(), timezone: z.string(), durationMinutes: z.number().int(), from: timestamp, to: timestamp,
  slots: z.array(slot), busy: z.array(slot),
});

const iso = (d: Date | null) => (d ? d.toISOString() : null);
function calendarView(c: CalendarRecord) {
  return {
    id: c.id, companyId: c.companyId, name: c.name, timezone: c.timezone, availability: (c.availability ?? null) as Record<string, unknown> | null,
    bufferMinutes: c.bufferMinutes, minNoticeMinutes: c.minNoticeMinutes, slotIntervalMinutes: c.slotIntervalMinutes,
    version: c.version, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
  };
}
function bookingView(a: AppointmentRecord) {
  return {
    id: a.id, companyId: a.companyId, calendarId: a.calendarId, customerName: a.customerName, customerEmail: a.customerEmail,
    customerPhone: a.customerPhone, startsAt: iso(a.startsAt), endsAt: iso(a.endsAt), status: a.status, statusReason: a.statusReason,
    cancelledBy: a.cancelledBy, cancelledAt: iso(a.cancelledAt), staffUserId: a.staffUserId, serviceId: a.serviceId,
    serviceVersion: a.serviceVersion, priceCents: a.priceCents, currency: a.currency, seriesId: a.seriesId, seriesIndex: a.seriesIndex,
    metadata: a.metadata, version: a.version, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt),
  };
}

/** The service's own field names, in the request's camelCase. */
const FIELD_NAMES: ReadonlyArray<[RegExp, string]> = [
  [/\bcalendar_id\b/g, 'calendarId'], [/\bcustomer_name\b/g, 'customerName'], [/\bcustomer_email\b/g, 'customerEmail'],
  [/\bcustomer_phone\b/g, 'customerPhone'], [/\bstarts_at\b/g, 'startsAt'], [/\bends_at\b/g, 'endsAt'], [/\blocal_start\b/g, 'localStart'],
  [/\bservice_id\b/g, 'serviceId'], [/\bstaff_user_id\b/g, 'staffUserId'], [/\bduration_minutes\b/g, 'durationMinutes'],
];
const camel = (message: string) => FIELD_NAMES.reduce((text, [pattern, name]) => text.replace(pattern, name), message);

/** Booking rule errors in the v1 error shape. Not found becomes null, which the kernel answers as 404. */
async function serviceCall<T>(work: () => Promise<T>): Promise<T | null> {
  try { return await work(); } catch (error) {
    if (!(error instanceof ChatbotError)) throw error;
    const message = camel(error.message);
    if (error.status === 404) return null;
    if (error.status === 503) throw new BusinessHttpError(503, 'Bookings are not available right now.', 'BOOKINGS_UNAVAILABLE');
    if (error.status === 409) {
      if (/idempotency key was already used/i.test(error.message)) throw new BusinessHttpError(409, 'This Idempotency-Key was already used for a different booking request.', 'IDEMPOTENCY_KEY_REUSED');
      if (/changed, reload and try again/.test(error.message)) throw new BusinessHttpError(409, message, 'VERSION_CONFLICT');
      throw new BusinessHttpError(409, message, 'BOOKING_CONFLICT');
    }
    if (error.status === 429) throw new BusinessHttpError(429, message, 'RATE_LIMITED');
    if (error.message.startsWith('Validation failed')) throw new BusinessHttpError(400, message, 'INVALID_REQUEST');
    if (error.status === 422) throw new BusinessHttpError(422, message, 'BOOKING_REJECTED');
    throw new BusinessHttpError(400, message, 'INVALID_REQUEST');
  }
}

/** The booking service over this request's tenant transaction. Its nested transactions are savepoints, and the
 * notification bridge is held until the request commits. */
function bookingsFor(client: TenantQueryClient, input: V1Input): { service: BookingService; storage: Storage } {
  if (!isBookingsEnabled(process.env)) throw new BusinessHttpError(503, 'Bookings are not available right now.', 'BOOKINGS_UNAVAILABLE');
  const base = drizzle(client as unknown as PoolClient);
  let depth = 0;
  const db = Object.assign(Object.create(base) as object, {
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      const name = `api_v1_booking_${++depth}`;
      await client.query(`SAVEPOINT ${name}`);
      try {
        const result = await work(db);
        await client.query(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
        throw error;
      } finally { depth -= 1; }
    },
  }) as unknown as StorageDb;
  const storage = createDrizzleBookingStorage({ db });
  const service = createBookingService({
    storage, enabled: true,
    bridgeEvent: (...args) => input.onCommit(() => emitBridgeEvent(...args)),
  });
  return { service, storage };
}

const id = (v: unknown) => v as string;
const actorOf = (actor: string) => `user:${actor}`;

export const bookingRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/calendars', operationId: 'listCalendars', tag: 'Bookings', summary: 'List the business\'s booking calendars',
    requiredRole: 'member', query: listQuery, response: calendarRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      const rows = await serviceCall(() => bookingsFor(db, input).service.listCalendars(co));
      return pageOf((rows ?? []).slice(offset, offset + limit).map(calendarView), limit, offset);
    },
  },
  {
    method: 'get', path: '/calendars/:calendarId/availability', operationId: 'getCalendarAvailability', tag: 'Bookings',
    summary: 'Free times on a calendar (at most 31 days), for a service, a staff member or a length in minutes',
    requiredRole: 'member', params: calendarId,
    query: z.object({ ...range, durationMinutes: minutes.optional(), serviceId: uuid.optional(), staffUserId: staffId.optional() }).strict(),
    response: availabilityRecord,
    run: (db, co, input) => {
      const q = input.query;
      return serviceCall(() => bookingsFor(db, input).service.getAvailability(co, id(input.params.calendarId).toLowerCase(), {
        from: q.from, to: q.to,
        ...(q.durationMinutes === undefined ? {} : { duration_minutes: Number(q.durationMinutes) }),
        ...(q.serviceId === undefined ? {} : { service_id: q.serviceId }),
        ...(q.staffUserId === undefined ? {} : { staff_user_id: q.staffUserId }),
      }));
    },
  },
  {
    method: 'get', path: '/calendars/:calendarId/bookings', operationId: 'listCalendarBookings', tag: 'Bookings',
    summary: 'Bookings on a calendar that overlap a range of at most 31 days, earliest first',
    requiredRole: 'member', params: calendarId, query: listQuery.extend(range).strict(), response: bookingRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      const rows = await serviceCall(() => bookingsFor(db, input).service.listAppointments(co, id(input.params.calendarId).toLowerCase(), { from: input.query.from, to: input.query.to }));
      return rows ? pageOf(rows.slice(offset, offset + limit).map(bookingView), limit, offset) : null;
    },
  },
  {
    method: 'get', path: '/bookings/:bookingId', operationId: 'getBooking', tag: 'Bookings', summary: 'Read one booking',
    requiredRole: 'member', params: bookingId, response: bookingRecord,
    run: async (db, co, input) => {
      const row = await serviceCall(() => bookingsFor(db, input).storage.findAppointment(co, id(input.params.bookingId).toLowerCase()));
      return row ? bookingView(row) : null;
    },
  },
  {
    method: 'post', path: '/bookings', operationId: 'createBooking', tag: 'Bookings',
    summary: 'Book a time. The calendar\'s hours, notice, staff availability and the catalogue price are checked on the server',
    requiredRole: 'member', idempotent: true, response: bookingRecord,
    body: z.object({
      calendarId: uuid, customerName: z.string().trim().min(1).max(255),
      customerEmail: z.string().max(254).optional(), customerPhone: z.string().max(16).optional(),
      startsAt: instant, endsAt: instant, serviceId: uuid.optional(), staffUserId: staffId.optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }).strict(),
    run: async (db, co, input, actor) => {
      const b = input.body;
      const row = await serviceCall(() => bookingsFor(db, input).service.book(co, {
        calendar_id: id(b.calendarId).toLowerCase(), customer_name: b.customerName, starts_at: b.startsAt, ends_at: b.endsAt,
        ...(b.customerEmail === undefined ? {} : { customer_email: b.customerEmail }),
        ...(b.customerPhone === undefined ? {} : { customer_phone: b.customerPhone }),
        ...(b.serviceId === undefined ? {} : { service_id: b.serviceId }),
        ...(b.staffUserId === undefined ? {} : { staff_user_id: b.staffUserId }),
        ...(b.metadata === undefined ? {} : { metadata: b.metadata }),
      }, { idempotencyKey: input.idempotencyKey, actor: actorOf(actor) }));
      if (row === null) throw new BusinessHttpError(404, 'That calendar or service was not found.', 'NOT_FOUND');
      return bookingView(row);
    },
  },
  {
    method: 'patch', path: '/bookings/:bookingId/time', operationId: 'rescheduleBooking', tag: 'Bookings',
    summary: 'Move a confirmed booking: startsAt and endsAt, or localStart in the calendar\'s timezone (keeps the length)',
    requiredRole: 'member', params: bookingId, response: bookingRecord,
    body: z.union([
      z.object({ startsAt: instant, endsAt: instant, expectedVersion: version }).strict(),
      z.object({ localStart: z.string().min(1).max(40), expectedVersion: version }).strict(),
    ]),
    run: async (db, co, input, actor) => {
      const b = input.body;
      const change = b.localStart === undefined ? { starts_at: b.startsAt, ends_at: b.endsAt } : { local_start: b.localStart };
      const row = await serviceCall(() => bookingsFor(db, input).service.reschedule(co, id(input.params.bookingId).toLowerCase(), change,
        { expectedVersion: b.expectedVersion as number, actor: actorOf(actor) }));
      return row ? bookingView(row) : null;
    },
  },
  {
    method: 'post', path: '/bookings/:bookingId/cancel', operationId: 'cancelBooking', tag: 'Bookings', summary: 'Cancel a booking for the business',
    requiredRole: 'member', params: bookingId, response: bookingRecord,
    body: z.object({ expectedVersion: version, reason: z.string().trim().min(1).max(500).optional() }).strict(),
    run: async (db, co, input, actor) => {
      const row = await serviceCall(() => bookingsFor(db, input).service.cancel(co, id(input.params.bookingId).toLowerCase(), input.body.reason ?? null,
        { by: 'owner', expectedVersion: input.body.expectedVersion as number, actor: actorOf(actor) }));
      return row ? bookingView(row) : null;
    },
  },
]);
