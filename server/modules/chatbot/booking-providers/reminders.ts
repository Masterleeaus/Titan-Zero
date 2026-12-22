/**
 * Reminder dispatcher. Decides when a booking's reminder is due, and sends it through an injected ReminderSender.
 *
 * Rules:
 *  - A reminder is due at (appointment start minus leadMinutes). A booking that is already inside the lead
 *    window when it is made is due straight away.
 *  - Once per booking per channel. The ledger row for (company, appointment, channel) is claimed before the send.
 *    Any later run finds the row and skips. Just before the sender is called the row is marked transport_started.
 *    A run that stopped after the claim but before that mark left no send behind, so a later run takes the claim
 *    over after REMINDER_CLAIM_LEASE_MS and re-checks everything. A started send with no outcome is never resent;
 *    each run counts it as uncertain so the workers tick reports it for reconciliation.
 *  - Never after cancellation. The booking is read again after the claim and before the send. A cancelled or
 *    missing booking marks the ledger row cancelled and sends nothing. cancelReminders() also blocks future sends
 *    for a booking when the caller cancels it.
 *  - Bookings are read through the bookings service's public functions. This module never touches its tables.
 *
 * Changed booking evidence is never sent from a stale snapshot. Uncertain delivery is retained for reconciliation.
 * Known limit: a cancel that lands while the sender is already sending cannot be undone. See DECISIONS.md.
 */
import { requireCompanyId } from "../chatbot-scope.ts";
import type { BookingService } from "../bookings/index.ts";
import type { AppointmentRecord, ReminderChannel } from "../bookings/types.ts";
import { REMINDER_CHANNELS } from "../bookings/types.ts";
import type { HttpClient, ReminderSendResult, ReminderSender } from "../contracts/index.ts";
import { REMINDER_CLAIM_LEASE_MS, REMINDER_LEAD_MAX_MINUTES, REMINDER_LEAD_MIN_MINUTES, REMINDER_UNCERTAIN_WINDOW_MS, type ReminderLedgerStore } from "./types.ts";
import { MINUTE_MS } from "./util.ts";
import { logger } from '../../../utils/logger.ts';

export interface ReminderConfig {
  /** Channels to send on. Each booking gets one reminder per channel. */
  channels: ReminderChannel[];
  /** How long before the start the reminder goes out, in minutes (5 to 10080). */
  leadMinutes: number;
  /** Locale for the reminder text. Defaults to en-AU. */
  locale?: string;
}

export interface ReminderSentEvent {
  companyId: string;
  appointmentId: string;
  channel: ReminderChannel;
  sentAt: Date;
}

export interface ReminderDispatcherDeps {
  bookings: Pick<BookingService, "listCalendars" | "listAppointments">;
  ledger: ReminderLedgerStore;
  /** Injected senders, one per channel. A channel with no sender is skipped. */
  senders: Partial<Record<ReminderChannel, ReminderSender>>;
  http: HttpClient;
  config: ReminderConfig;
  now?: () => Date;
  /**
   * Called once per reminder, after the send succeeds and its ledger row is marked sent. Not called for a failed
   * or skipped send. A throw is logged and does not undo the send.
   */
  onSent?: (event: ReminderSentEvent) => Promise<void> | void;
}

export interface ReminderRunSummary {
  due: number;
  sent: number;
  failed: number;
  skipped: number;
  /**
   * Sends that were started but never recorded an outcome (the run stopped mid-send). Not retried. Always set by the
   * dispatcher; optional so an activation gate's empty run can stay as it is.
   */
  uncertain?: number;
}

export interface ReminderDispatcher {
  runDue(companyId: string): Promise<ReminderRunSummary>;
  /** Blocks every future reminder for this booking. Call it when the booking is cancelled. */
  cancelReminders(companyId: string, appointmentId: string): Promise<void>;
}

function validateConfig(config: ReminderConfig): Required<ReminderConfig> {
  if (
    !Number.isInteger(config.leadMinutes) ||
    config.leadMinutes < REMINDER_LEAD_MIN_MINUTES ||
    config.leadMinutes > REMINDER_LEAD_MAX_MINUTES
  ) {
    throw new RangeError("leadMinutes must be an integer from 5 to 10080");
  }
  if (!Array.isArray(config.channels) || config.channels.length === 0) {
    throw new RangeError("at least one reminder channel is required");
  }
  const seen = new Set<string>();
  for (const channel of config.channels) {
    if (!(REMINDER_CHANNELS as readonly string[]).includes(channel)) throw new RangeError("unknown reminder channel");
    if (seen.has(channel)) throw new RangeError("reminder channels must be unique");
    seen.add(channel);
  }
  return { channels: [...config.channels], leadMinutes: config.leadMinutes, locale: config.locale ?? "en-AU" };
}

/** Email goes to the email address. SMS and WhatsApp go to the phone number. Other channels have no recipient yet. */
function recipientFor(channel: ReminderChannel, appointment: AppointmentRecord): string | null {
  if (channel === "email") return appointment.customerEmail;
  if (channel === "sms" || channel === "whatsapp") return appointment.customerPhone;
  return null;
}

function reminderBody(appointment: AppointmentRecord, timezone: string, locale: string): string {
  const when = new Intl.DateTimeFormat(locale, { timeZone: timezone, dateStyle: "full", timeStyle: "short" }).format(
    appointment.startsAt,
  );
  return `Hi ${appointment.customerName}, a reminder that your appointment is on ${when} (${timezone}).`;
}

export function createReminderDispatcher(deps: ReminderDispatcherDeps): ReminderDispatcher {
  const config = validateConfig(deps.config);
  for (const [channel, sender] of Object.entries(deps.senders)) {
    if (sender && sender.channel !== channel) throw new RangeError("sender channel does not match its key");
  }
  const now = deps.now ?? (() => new Date());
  const leadMs = config.leadMinutes * MINUTE_MS;

  /** Re-read the canonical due window, not only the original start minute. */
  const freshAppointment = async (companyId: string, calendarId: string, appointment: AppointmentRecord, at: Date) => {
    const rows = await deps.bookings.listAppointments(companyId, calendarId, {
      from: at.toISOString(),
      to: new Date(at.getTime() + leadMs).toISOString(),
    });
    const matches=rows.filter(row=>row.id===appointment.id);
    if(matches.length>1||matches.some(row=>row.companyId!==companyId||row.calendarId!==calendarId))throw Error("reminder_scope_mismatch");
    return matches[0]??null;
  };

  return {
    async runDue(companyId) {
      const scope = requireCompanyId(companyId);
      const current = now();
      const horizon = new Date(current.getTime() + leadMs);
      const summary: ReminderRunSummary = { due: 0, sent: 0, failed: 0, skipped: 0, uncertain: 0 };

      const calendars = await deps.bookings.listCalendars(scope);
      for (const calendar of calendars) {
        if(calendar.companyId!==scope)throw Error("reminder_scope_mismatch");
        const rows = await deps.bookings.listAppointments(scope, calendar.id, {
          from: current.toISOString(),
          to: horizon.toISOString(),
        });
        for (const appointment of rows) {
          if(appointment.companyId!==scope||appointment.calendarId!==calendar.id)throw Error("reminder_scope_mismatch");
          if (appointment.status !== "confirmed") continue;
          if (appointment.startsAt.getTime() <= current.getTime()) continue;
          const sendAt = new Date(appointment.startsAt.getTime() - leadMs);
          if (sendAt.getTime() > current.getTime()) continue;

          for (const channel of config.channels) {
            summary.due += 1;
            const sender = deps.senders[channel];
            const recipient = recipientFor(channel, appointment);
            if (!sender || !recipient) {
              summary.skipped += 1;
              continue;
            }

            const idempotencyKey = `${appointment.id}:${channel}:${sendAt.toISOString()}`;
            const claimed = await deps.ledger.claim(scope, appointment.id, channel, idempotencyKey, current);
            if (!claimed) {
              summary.skipped += 1;
              continue;
            }

            // Re-read all send evidence after claiming, including current clock and timezone.
            // No transport has been invoked, so a changed/moved/missing record may safely release
            // this claim for a future scan (a known cancellation stays terminal).
            const at=now();
            const fresh=await freshAppointment(scope,calendar.id,appointment,at);
            if(fresh?.status==="cancelled"){
              await deps.ledger.complete(scope,appointment.id,channel,{status:"cancelled"},at);
              summary.skipped++;
              continue;
            }
            const freshCalendars=(await deps.bookings.listCalendars(scope)).filter(c=>c.id===calendar.id);
            if(freshCalendars.length>1||freshCalendars.some(c=>c.companyId!==scope))throw Error("reminder_scope_mismatch");
            const freshCalendar=freshCalendars[0];
            if(!fresh||fresh.status!=="confirmed"||!freshCalendar||
               fresh.version!==appointment.version||fresh.startsAt.getTime()!==appointment.startsAt.getTime()||
               fresh.endsAt.getTime()!==appointment.endsAt.getTime()||fresh.customerName!==appointment.customerName||
               recipientFor(channel,fresh)!==recipient||freshCalendar.timezone!==calendar.timezone||
               !Number.isFinite(at.getTime())||fresh.startsAt.getTime()<=at.getTime()||
               fresh.startsAt.getTime()-leadMs>at.getTime()){
              await deps.ledger.release(scope,appointment.id,channel,current);
              summary.skipped++;
              continue;
            }

            // Last durable step before the provider call. If the claim was taken over meanwhile, do not send.
            const startedAt=now();
            if(!await deps.ledger.markTransportStarted(scope,appointment.id,channel,current,startedAt)){
              summary.skipped++;
              continue;
            }
            let result: ReminderSendResult;
            try {
              result = await sender.send(
                {
                  companyId: scope,
                  appointmentId: appointment.id,
                  channel,
                  recipient: recipientFor(channel,fresh) as string,
                  body: reminderBody(fresh, freshCalendar.timezone, config.locale),
                  idempotencyKey,
                },
                deps.http,
              );
            } catch {
              // A provider may have accepted before the exception. Retain the durable
              // receipt; a header is not proof that the transport deduplicates.
              result = { status: "failed", retryable: false, reason: "delivery_uncertain" };
            }

            if (result.status === "sent") {
              await deps.ledger.complete(scope, appointment.id, channel, {
                status: "sent",
                externalMessageId: result.externalMessageId,
              }, now());
              summary.sent += 1;
              if (deps.onSent) {
                try {
                  await deps.onSent({ companyId: scope, appointmentId: appointment.id, channel, sentAt: now() });
                } catch (hookError) {
                  logger.error("[reminders] onSent hook failed", hookError instanceof Error ? hookError.message : "unknown");
                }
              }
            } else if (result.retryable) {
              await deps.ledger.release(scope, appointment.id, channel, startedAt);
              summary.failed += 1;
            } else {
              await deps.ledger.complete(scope, appointment.id, channel, { status: "failed", reason: result.reason }, now());
              summary.failed += 1;
            }
          }
        }
      }
      const checked = now();
      summary.uncertain = await deps.ledger.countUncertain(
        scope,
        new Date(checked.getTime() - REMINDER_UNCERTAIN_WINDOW_MS),
        new Date(checked.getTime() - REMINDER_CLAIM_LEASE_MS),
      );
      return summary;
    },

    async cancelReminders(companyId, appointmentId) {
      const scope = requireCompanyId(companyId);
      for (const channel of config.channels) {
        await deps.ledger.cancel(scope, appointmentId, channel, now());
      }
    },
  };
}
