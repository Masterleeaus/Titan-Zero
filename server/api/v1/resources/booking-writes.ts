/** /api/v1 booking writes (#1407 plan item 6, slice 2): book, move and cancel for the business's current owner or
 * admin, through the canonical booking service the booking screens, the website widget and Front Desk use (#630).
 * Hours, notice, staff availability and time off, catalogue price, overlap and version checks are the service's own.
 *
 * Contract, per the review hold on #1432:
 * - Answers are the same minimal summary as the booking reads (id, company, calendar, start, end, status, version):
 *   never the customer's name, email, phone, free-form metadata or a cancellation reason, in data or in an error.
 * - Every write needs an Idempotency-Key, recorded in the canonical booking ledger per company, operation and
 *   caller. Requests with the same key are serialized by a transaction lock, and a key already in the ledger is
 *   answered from the ledger before any booking rule runs: the stored request fingerprint must match, and the answer
 *   stands only while the booking is still as that write left it. Otherwise 409 IDEMPOTENCY_KEY_REUSED, so a stale
 *   receipt never reads as current and a later rule or clock change cannot turn an exact retry into a refusal.
 * - No customer messaging consent is recorded, as with the signed Front Desk transport: only the booking screens and
 *   the widget, which ask the customer, record it.
 * - Local only: the service runs in the request's own tenant transaction on desk_app with its nested transactions as
 *   savepoints, and this lane sends nothing to the external booking event bridge, whose events carry customer
 *   details that no API caller has been authorized to pass on.
 * - The CHATBOT_BOOKINGS_ENABLED switch applies: while it is off every route answers 503 BOOKINGS_UNAVAILABLE. */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { ChatbotError } from '../../../modules/chatbot/chatbot-scope.ts';
import { createBookingService, type BookingService } from '../../../modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { isBookingsEnabled } from '../../../modules/chatbot/bookings/flags.ts';
import type { AppointmentRecord } from '../../../modules/chatbot/bookings/types.ts';
import { requestFingerprint } from '../../../modules/chatbot/bookings/idempotency.ts';
import { validateAppointmentInput, validateReason, validateRescheduleInput } from '../../../modules/chatbot/bookings/validation.ts';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';
import { uuid, type V1Input, type V1Route } from '../kernel.ts';
import { bookingRecord } from './bookings.ts';

type StorageDb = Parameters<typeof createDrizzleBookingStorage>[0]['db'];
type Storage = ReturnType<typeof createDrizzleBookingStorage>;
type Operation = 'create' | 'reschedule' | 'cancel';

const canonicalUuid = uuid.transform(value => value.toLowerCase());
const bookingId = z.object({ bookingId: canonicalUuid }).strict();
const instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, 'ISO 8601 with an offset or Z');
const version = z.number().int().min(1).max(2147483647);
const id = (value: unknown) => value as string;

const unavailable = () => new BusinessHttpError(503, 'Bookings are not available right now.', 'BOOKINGS_UNAVAILABLE');
const reused = () => new BusinessHttpError(409, 'This Idempotency-Key was used for a booking request that has since changed, or for a different request. Read the booking before trying again.', 'IDEMPOTENCY_KEY_REUSED');

function summary(record: AppointmentRecord) {
  const parsed = bookingRecord.safeParse({
    id: record.id, companyId: record.companyId, calendarId: record.calendarId, startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(), status: record.status, version: record.version,
  });
  if (!parsed.success) throw new BusinessHttpError(503, 'Booking records require reconciliation.', 'BOOKINGS_UNAVAILABLE');
  return parsed.data;
}
const sameInstant = (stored: Date, sent: unknown) => stored.getTime() === new Date(id(sent)).getTime();

/** Booking rule refusals with fixed v1 messages that echo no caller input or customer detail. */
function refusal(error: unknown): never {
  if (!(error instanceof ChatbotError)) throw error;
  if (error.status === 503) throw unavailable();
  if (/idempotency key was already used/i.test(error.message)) throw reused();
  if (error.status === 404) throw new BusinessHttpError(404, 'That calendar, service or booking was not found.', 'NOT_FOUND');
  if (error.status === 409 && /changed, reload and try again/.test(error.message)) throw new BusinessHttpError(409, 'The booking changed since it was read. Read it again and retry.', 'VERSION_CONFLICT');
  if (error.status === 409 && /^Staff must review this booking change/.test(error.message)) throw new BusinessHttpError(409, 'This booking has a linked visit that staff must review first. Nothing was changed.', 'LINKED_VISIT_REVIEW_REQUIRED');
  if (error.status === 409 && /^The linked visit is being updated/.test(error.message)) throw new BusinessHttpError(409, 'The linked visit is being updated. Read the booking again and retry.', 'LINKED_VISIT_BUSY');
  if (error.status === 409) throw new BusinessHttpError(409, 'That time is not available. Nothing was booked or changed.', 'BOOKING_CONFLICT');
  if (error.status === 429) throw new BusinessHttpError(429, 'Too many booking requests. Try again shortly.', 'RATE_LIMITED');
  if (error.message.startsWith('Validation failed')) throw new BusinessHttpError(400, 'Check the booking details and try again.', 'INVALID_REQUEST');
  if (error.status === 422) throw new BusinessHttpError(422, 'The booking rules did not accept that time, for example outside working hours, too little notice or staff away.', 'BOOKING_REJECTED');
  throw new BusinessHttpError(400, 'Check the booking details and try again.', 'INVALID_REQUEST');
}

/** The canonical service over this request's tenant transaction: nested transactions are savepoints, no consent
 * recorder is passed, and booking events are not sent to the external bridge. */
function bookingsFor(client: TenantQueryClient): { service: BookingService; storage: Storage } {
  if (!isBookingsEnabled(process.env)) throw unavailable();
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
  const service = createBookingService({ storage, enabled: true, bridgeEvent: () => {} });
  return { service, storage };
}

/** Runs one keyed write. Same-key v1 requests wait for each other (transaction-scoped advisory lock), so the
 * ledger read below is current for this lane. A key already in the ledger is a replay: its stored fingerprint must
 * equal this request's, computed exactly as the canonical service computes it, and it answers the stored booking only
 * while that booking is exactly the one this request names and still as the write left it. The service is not called
 * again, so no booking rule, clock or staff check can change the answer to an exact retry.
 *
 * A new key goes to the canonical writer. The booking screens share that ledger under the same caller and key but not
 * this lock, so the writer can itself find a receipt committed after our ledger read and answer the booking as it is
 * now. Every writer result therefore passes the same exact check (a fresh write always does), and a duplicate-key
 * refusal re-reads the ledger: a newly committed exact receipt is answered by the same check; anything else is 409. */
async function keyedWrite(
  db: TenantQueryClient, companyId: string, input: V1Input, actor: string, operation: Operation, request: unknown,
  write: (service: BookingService, options: { idempotencyKey: string; actor: string }) => Promise<AppointmentRecord>,
  asWritten: (record: AppointmentRecord) => boolean,
) {
  const { service, storage } = bookingsFor(db);
  const options = { idempotencyKey: id(input.idempotencyKey), actor: `user:${actor}` };
  const exact = (record: AppointmentRecord | null): AppointmentRecord => {
    if (!record || record.companyId !== companyId || !asWritten(record)) throw reused();
    return record;
  };
  const fromLedger = async () => {
    const seen = await storage.findBookingRequest(companyId, operation, options.actor, options.idempotencyKey);
    if (!seen) return null;
    if (seen.requestHash !== requestFingerprint(companyId, operation, options.actor, request)) throw reused();
    return summary(exact(await storage.findAppointment(companyId, seen.appointmentId)));
  };
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`api_v1_booking_key:${companyId}:${operation}:${options.actor}:${options.idempotencyKey}`]);
  const earlier = await fromLedger();
  if (earlier) return earlier;
  let record: AppointmentRecord;
  try { record = await write(service, options); } catch (error) {
    if (error instanceof ChatbotError && error.status === 409 && error.message === 'Duplicate request') {
      const raced = await fromLedger();
      if (raced) return raced;
    }
    refusal(error);
  }
  return summary(exact(record));
}

/** A request body exactly as the canonical service fingerprints it; validation failures are a 400. */
function canonicalRequest(build: () => unknown): unknown {
  try { return build(); } catch (error) { refusal(error); }
}

export const bookingWriteRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'post', path: '/bookings', operationId: 'createBooking', tag: 'Bookings',
    summary: 'Book a time on a calendar (owner or admin). The booking rules and catalogue price are checked on the server',
    idempotent: true, response: bookingRecord, noStore: true,
    body: z.object({
      calendarId: canonicalUuid, customerName: z.string().trim().min(1).max(255),
      customerEmail: z.string().max(254).optional(), customerPhone: z.string().max(16).optional(),
      startsAt: instant, endsAt: instant, serviceId: canonicalUuid.optional(), staffUserId: canonicalUuid.optional(),
    }).strict(),
    run: (db, co, input, actor) => {
      const b = input.body;
      const booking = {
        calendar_id: b.calendarId, customer_name: b.customerName, starts_at: b.startsAt, ends_at: b.endsAt,
        ...(b.customerEmail === undefined ? {} : { customer_email: b.customerEmail }),
        ...(b.customerPhone === undefined ? {} : { customer_phone: b.customerPhone }),
        ...(b.serviceId === undefined ? {} : { service_id: b.serviceId }),
        ...(b.staffUserId === undefined ? {} : { staff_user_id: b.staffUserId }),
      };
      const request = canonicalRequest(() => ({ status: 'confirmed', value: validateAppointmentInput(booking, null) }));
      return keyedWrite(db, co, input, actor, 'create', request, (service, options) => service.book(co, booking, options),
        r => r.calendarId === b.calendarId && r.version === 1 && r.status === 'confirmed' && sameInstant(r.startsAt, b.startsAt) && sameInstant(r.endsAt, b.endsAt));
    },
  },
  {
    method: 'patch', path: '/bookings/:bookingId/time', operationId: 'rescheduleBooking', tag: 'Bookings',
    summary: 'Move a confirmed booking to startsAt and endsAt, with the version that was read (owner or admin)',
    params: bookingId, idempotent: true, response: bookingRecord, noStore: true,
    body: z.object({ startsAt: instant, endsAt: instant, expectedVersion: version }).strict(),
    run: (db, co, input, actor) => {
      const b = input.body;
      const bookingId = id(input.params.bookingId), change = { starts_at: b.startsAt, ends_at: b.endsAt };
      const request = canonicalRequest(() => ({ appointmentId: bookingId, body: validateRescheduleInput(change), expectedVersion: b.expectedVersion }));
      return keyedWrite(db, co, input, actor, 'reschedule', request, (service, options) => service.reschedule(co, bookingId, change,
        { ...options, expectedVersion: b.expectedVersion as number }),
      r => r.id === bookingId && r.version === (b.expectedVersion as number) + 1 && r.status === 'confirmed' && sameInstant(r.startsAt, b.startsAt) && sameInstant(r.endsAt, b.endsAt));
    },
  },
  {
    method: 'post', path: '/bookings/:bookingId/cancel', operationId: 'cancelBooking', tag: 'Bookings',
    summary: 'Cancel a booking for the business, with the version that was read (owner or admin)',
    params: bookingId, idempotent: true, response: bookingRecord, noStore: true,
    body: z.object({ expectedVersion: version, reason: z.string().trim().min(1).max(500).optional() }).strict(),
    run: (db, co, input, actor) => {
      const bookingId = id(input.params.bookingId), reason = input.body.reason ?? null, expectedVersion = input.body.expectedVersion as number;
      const request = canonicalRequest(() => ({ appointmentId: bookingId, to: 'cancelled', reason: validateReason(reason), by: 'owner', expectedVersion }));
      return keyedWrite(db, co, input, actor, 'cancel', request, (service, options) => service.cancel(co, bookingId, reason,
        { ...options, by: 'owner', expectedVersion }), r => r.id === bookingId && r.version === expectedVersion + 1 && r.status === 'cancelled');
    },
  },
]);
