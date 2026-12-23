/**
 * Types private to the booking-providers folder. Contract types come from ../contracts/index.ts and are not
 * redefined here.
 */
import type {
  CalendarBookingWindow,
  CalendarConnectionRef,
  CalendarCredentials,
  CalendarExternalBooking,
  CalendarProvider,
  CalendarProviderKey,
  HttpClient,
} from "../contracts/index.ts";
import type { StoredSealed } from "../secrets/sealed-form.ts";

/** Lower bound on the reminder lead time, in minutes. */
export const REMINDER_LEAD_MIN_MINUTES = 5;
/** Upper bound on the reminder lead time: one week. */
export const REMINDER_LEAD_MAX_MINUTES = 7 * 24 * 60;

/** Same shape as the contract's CalendarBookingWindow. Kept as a name so existing callers compile. */
export type ExternalWindow = CalendarBookingWindow;

export type RemoteBookingStatus = CalendarExternalBooking["status"];

/** One booking as the provider reports it. Same shape as the contract's CalendarExternalBooking. */
export type RemoteBooking = CalendarExternalBooking;

/** Lists bookings the provider holds for this connection. Used by reconciliation. */
export interface ExternalBookingLister {
  listBookings(
    ref: CalendarConnectionRef,
    window: ExternalWindow,
    credentials: CalendarCredentials,
    http: HttpClient,
  ): Promise<RemoteBooking[]>;
}

export type ManagedCalendarProvider = CalendarProvider & ExternalBookingLister;

export type LinkStatus = "active" | "cancelled";

/** Local record of a provider booking, keyed by company. Written when a provider booking is created. */
export interface ProviderLinkRecord {
  id: string;
  companyId: string;
  chatbotId: string;
  provider: CalendarProviderKey;
  externalEventTypeId: string;
  externalBookingId: string;
  appointmentId: string | null;
  startsAt: Date;
  endsAt: Date;
  status: LinkStatus;
  manageUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewProviderLink {
  chatbotId: string;
  provider: CalendarProviderKey;
  externalEventTypeId: string;
  externalBookingId: string;
  appointmentId: string | null;
  startsAt: Date;
  endsAt: Date;
  manageUrl: string | null;
}

export interface ProviderLinkStore {
  /** Inserts a link. A second insert for the same provider booking returns the existing row. */
  insertLink(companyId: string, input: NewProviderLink, now: Date): Promise<ProviderLinkRecord>;
  /** Links whose time range overlaps the window. */
  listLinks(companyId: string, provider: CalendarProviderKey, window: ExternalWindow): Promise<ProviderLinkRecord[]>;
  setLinkStatus(
    companyId: string,
    provider: CalendarProviderKey,
    externalBookingId: string,
    status: LinkStatus,
    now: Date,
  ): Promise<boolean>;
}

export type ReminderSendStatus = "sending" | "sent" | "failed" | "cancelled";

export interface ReminderSendRecord {
  companyId: string;
  appointmentId: string;
  channel: string;
  status: ReminderSendStatus;
  idempotencyKey: string;
  externalMessageId: string | null;
  reason: string | null;
  updatedAt: Date;
}

export type ReminderOutcome =
  | { status: "sent"; externalMessageId: string | null }
  | { status: "failed"; reason: string }
  | { status: "cancelled" };

/** Reason on a "sending" row once the sender has been called. Delivery is then uncertain until an outcome lands. */
export const REMINDER_TRANSPORT_STARTED = "transport_started";
/**
 * A "sending" row whose sender was never called is a pre-send claim. A run that stopped (crash, restart, timeout)
 * before calling the sender leaves one behind; after this lease a later run may take it over and re-check the
 * booking. A row whose sender was called is never taken over, because the provider may already have delivered it.
 */
export const REMINDER_CLAIM_LEASE_MS = 10 * 60_000;
/** How far back a started-but-unfinished send is still reported as uncertain. */
export const REMINDER_UNCERTAIN_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * One row per (company, appointment, channel). That row is the "once per booking" guarantee: once it exists,
 * no later run can claim it again, whatever its status. The one exception is a stale pre-send claim (see
 * REMINDER_CLAIM_LEASE_MS), where no send was attempted.
 *
 * The claim token is the `now` passed to claim(): the row's updatedAt. Token-guarded calls change the row only while
 * it still carries that token, so a run that was taken over cannot release or start the new owner's claim.
 */
export interface ReminderLedgerStore {
  /**
   * Inserts a "sending" row when none exists, or takes over a pre-send claim (no reason) last touched at least
   * REMINDER_CLAIM_LEASE_MS before `now`. Returns true when the row is now held with token `now`.
   */
  claim(companyId: string, appointmentId: string, channel: string, idempotencyKey: string, now: Date): Promise<boolean>;
  /**
   * Records that the sender is about to be called: sets reason REMINDER_TRANSPORT_STARTED and updatedAt `now` on the
   * pre-send claim holding token `claimedAt`. Returns false when the claim was lost; the caller must not send.
   */
  markTransportStarted(companyId: string, appointmentId: string, channel: string, claimedAt: Date, now: Date): Promise<boolean>;
  complete(companyId: string, appointmentId: string, channel: string, outcome: ReminderOutcome, now: Date): Promise<void>;
  /**
   * Deletes a "sending" row so the reminder can be tried again. With `token`, only while the row's updatedAt is that
   * token (the claim time before the send, the transport-start time after a retryable failure).
   */
  release(companyId: string, appointmentId: string, channel: string, token?: Date): Promise<void>;
  /** Started sends with no outcome, last touched between `since` and `before`. Delivery is uncertain; never resent. */
  countUncertain(companyId: string, since: Date, before: Date): Promise<number>;
  /** Inserts a "cancelled" row when none exists. A row already in "sending" or "sent" is left alone. */
  cancel(companyId: string, appointmentId: string, channel: string, now: Date): Promise<void>;
  find(companyId: string, appointmentId: string, channel: string): Promise<ReminderSendRecord | null>;
}

/**
 * pending: the provider call has started and its outcome is not known yet.
 * booked: the provider accepted the booking; the external id and manage link are stored for replay.
 * rejected: the provider refused the request (a 4xx or 429), so no booking exists and the same key may be retried.
 * unknown: the call timed out, the connection failed, or the reply could not be read. A booking may exist.
 *          Nothing retries it automatically; the operator checks the provider first.
 */
export type BookingAttemptStatus = "pending" | "booked" | "rejected" | "unknown";

export interface BookingAttemptRecord {
  companyId: string;
  provider: CalendarProviderKey;
  idempotencyKey: string;
  /** Hash of the booking fields. A retry with the same key and different fields is refused. */
  requestHash: string;
  status: BookingAttemptStatus;
  externalBookingId: string | null;
  manageUrl: string | null;
  updatedAt: Date;
}

export type BookingAttemptOutcome =
  | { status: "booked"; externalBookingId: string; manageUrl: string | null }
  | { status: "rejected" }
  | { status: "unknown" };

/** One row per (company, provider, idempotency key). That row is what stops a retry from posting a second booking. */
export interface BookingAttemptStore {
  /** Inserts a "pending" row when none exists. Returns the row and whether this call created it. */
  begin(
    companyId: string,
    provider: CalendarProviderKey,
    idempotencyKey: string,
    requestHash: string,
    now: Date,
  ): Promise<{ created: boolean; record: BookingAttemptRecord }>;
  /** Moves a "rejected" row back to "pending" for a deliberate retry. Returns false when the row is in any other state. */
  reclaim(companyId: string, provider: CalendarProviderKey, idempotencyKey: string, now: Date): Promise<boolean>;
  /** Moves a "pending" row to its final state. Returns false when the row is not pending. */
  settle(
    companyId: string,
    provider: CalendarProviderKey,
    idempotencyKey: string,
    outcome: BookingAttemptOutcome,
    now: Date,
  ): Promise<boolean>;
}

/** Encrypted calendar secrets. Only the sealed form is stored. Plaintext exists in memory for one call. */
export const CALENDAR_SECRET_PURPOSES = ["api_key", "webhook_secret"] as const;
export type CalendarSecretPurpose = (typeof CALENDAR_SECRET_PURPOSES)[number];

export interface CalendarSecretStorage {
  /** Insert or replace the sealed value for (company, provider, purpose). */
  put(companyId: string, provider: CalendarProviderKey, purpose: CalendarSecretPurpose, sealed: StoredSealed, now: Date): Promise<void>;
  /** Returns the sealed value, or null when absent or stored under another company. */
  get(companyId: string, provider: CalendarProviderKey, purpose: CalendarSecretPurpose): Promise<StoredSealed | null>;
}
