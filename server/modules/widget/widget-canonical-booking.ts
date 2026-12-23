/**
 * Voice chat widget booking on the canonical booking authority (#196, owner decision 2026-12-23: voice booking stays on).
 *
 * The widget route used to write the legacy `appointments` table, which the calendar and canonical booking never read.
 * A widget booking now goes through the same booking service as every other booking: one tenant transaction on the
 * restricted desk_app role, the calendar's working hours, notice, buffer and overlap checks, and a repeat-request key
 * so a voice agent that retries the same booking gets the same appointment back. booking.created and the lead are raised
 * only after the booking commits, with the canonical booking id.
 *
 * The company comes from the widget row, never from the caller. The booking goes on the company's only calendar; with
 * no calendar or several, nothing is written and the caller is told how to book instead.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { assertCompanyId, DEFAULT_APP_ROLE } from '../../infrastructure/database/tenant-context.ts';
import { emitBridgeEvent } from '../../connectors/bridge/event-bus.ts';
import { captureLead } from '../../connectors/leads/lead-capture.ts';
import { zonedWallTimeToInstant } from '../chatbot/bookings/availability.ts';
import { createBookingService } from '../chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../chatbot/bookings/drizzle-booking-storage.ts';
import { isBookingsEnabled } from '../chatbot/bookings/flags.ts';
import { ChatbotError } from '../chatbot/chatbot-scope.ts';

/** The length the widget books, as before. The calendar's own checks still apply. */
export const WIDGET_BOOKING_MINUTES = 30;

export interface WidgetBookingRequest {
  companyId: string;
  widgetId: string;
  widgetName: string | null;
  sessionId: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  /** YYYY-MM-DD, the calendar's local date. */
  date: string;
  /** HH:MM, 24-hour, the calendar's local time. */
  time: string;
  notes: string | null;
}

export type WidgetBookingResult =
  | { ok: true; status: 200; appointmentId: string; startsAt: Date; timezone: string; replayed: boolean }
  | { ok: false; status: 400 | 409 | 422 | 503; message: string };

export interface WidgetBookingDeps {
  db: NodePgDatabase<Record<string, unknown>>;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
  bridgeEvent?: typeof emitBridgeEvent;
  lead?: typeof captureLead;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const refuse = (status: 400 | 409 | 422 | 503, message: string): WidgetBookingResult => ({ ok: false, status, message });
const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const UNAVAILABLE = "Booking by voice isn't available for this business right now, so no appointment was made. Please book through the business's website or contact them directly.";

/** Book one widget appointment. Never throws for a business reason; database faults propagate to the route. */
export async function bookWidgetAppointment(deps: WidgetBookingDeps, request: WidgetBookingRequest): Promise<WidgetBookingResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  if (!isBookingsEnabled(env)) return refuse(503, UNAVAILABLE);
  // The booking tables' policies are granted to desk_app only. Never pick another role from configuration or input.
  if ((env.DESK_APP_DB_ROLE ?? DEFAULT_APP_ROLE) !== DEFAULT_APP_ROLE) return refuse(503, UNAVAILABLE);
  const companyId = assertCompanyId(request.companyId);
  const date = DATE.exec(request.date), time = TIME.exec(request.time);
  if (!date || !time) return refuse(400, 'Please give the date as YYYY-MM-DD and the time as HH:MM.');

  const afterCommit: Array<Parameters<typeof emitBridgeEvent>> = [];
  let outcome: WidgetBookingResult;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
      const role = await tx.execute(sql`SELECT rolname FROM pg_roles WHERE rolname = 'desk_app' AND NOT rolsuper AND NOT rolbypassrls`);
      if (role.rows.length !== 1) return refuse(503, UNAVAILABLE);
      await tx.execute(sql`SET LOCAL ROLE desk_app`);
      await tx.execute(sql`SELECT set_config('app.company_id', ${companyId}, true)`);
      // Nested storage transactions are savepoints inside this tenant transaction.
      const service = createBookingService({
        storage: createDrizzleBookingStorage({ db: tx, now }),
        enabled: true,
        now,
        bridgeEvent: (...args) => { afterCommit.push(args); },
      });
      const calendars = await service.listCalendars(companyId);
      if (calendars.length !== 1) return refuse(503, UNAVAILABLE);
      const calendar = calendars[0];
      const startsAt = zonedWallTimeToInstant(Number(date[1]), Number(date[2]), Number(date[3]), Number(time[1]), Number(time[2]), calendar.timezone);
      if (!Number.isFinite(startsAt.getTime())) return refuse(400, 'Please give the date as YYYY-MM-DD and the time as HH:MM.');
      if (startsAt.getTime() <= now().getTime()) return refuse(400, 'That time has already passed. Please choose a future time.');
      const booking = await service.book(companyId, {
        calendar_id: calendar.id,
        customer_name: request.customerName,
        customer_phone: request.customerPhone,
        ...(request.customerEmail ? { customer_email: request.customerEmail } : {}),
        starts_at: startsAt.toISOString(),
        ends_at: new Date(startsAt.getTime() + WIDGET_BOOKING_MINUTES * 60_000).toISOString(),
        metadata: { source: 'widget', widgetId: request.widgetId, ...(request.notes ? { notes: request.notes } : {}) },
      }, {
        // The same session asking for the same time and phone again gets the same booking back.
        actor: 'widget:' + hash('actor', request.widgetId).slice(0, 40),
        idempotencyKey: 'w:' + hash(request.sessionId, startsAt.toISOString(), request.customerPhone).slice(0, 60),
      });
      return { ok: true, status: 200, appointmentId: booking.id, startsAt: booking.startsAt, timezone: calendar.timezone, replayed: afterCommit.length === 0 };
    });
  } catch (error) {
    if (error instanceof ChatbotError && [409, 422].includes(error.status)) {
      // Booking-rule messages (outside working hours, time taken, notice) are written for customers; field validation is not.
      const message = error.message.startsWith('Validation failed') || error.message === 'Duplicate request'
        ? 'Some booking details were not accepted, so no appointment was made. Please check the name, phone number, email and time.'
        : error.message + '. No appointment was made.';
      return refuse(error.status as 409 | 422, message);
    }
    if (error instanceof ChatbotError && error.status === 404) return refuse(503, UNAVAILABLE);
    throw error;
  }
  if (outcome.ok && !outcome.replayed) {
    // Only a committed new booking reaches bridges and the lead inbox. Neither can fail the booking.
    for (const args of afterCommit) {
      try { (deps.bridgeEvent ?? emitBridgeEvent)(...args); } catch { /* the committed booking remains authoritative */ }
    }
    void (deps.lead ?? captureLead)(companyId, 'widget', {
      name: request.customerName,
      email: request.customerEmail || undefined,
      phone: request.customerPhone,
      message: `Booked through the website widget for ${request.date} at ${request.time}${request.notes ? `: ${request.notes}` : ''}`,
      sourceRef: outcome.appointmentId,
      origin: 'website',
    }).catch(() => undefined);
  }
  return outcome;
}
