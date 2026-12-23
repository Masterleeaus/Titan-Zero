/**
 * Domain types for the chatbot bookings slice. Ported from the Commerce Crew chatbot-booking extension
 * (ext_chatbot_calendars, ext_chatbot_appointments, ext_chatbot_booking_reminders). No runtime imports
 * except the constant arrays below.
 */

export const APPOINTMENT_STATUSES = ["confirmed", "waitlisted", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const REMINDER_CHANNELS = ["email", "sms", "whatsapp", "telegram", "web"] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];

export const REMINDER_STATUSES = ["queued", "sent", "failed", "cancelled"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A break inside one day's hours (#630, Scheduled BreakWindow), such as lunch. Times are "HH:MM", 24-hour. */
export interface DayBreak {
  start: string;
  end: string;
}

/** Working hours for one weekday in the calendar's own timezone. Times are "HH:MM", 24-hour. */
export interface DayHours {
  enabled: boolean;
  start: string;
  end: string;
  /** Times inside start..end that are not bookable (#630). Optional; absent means no breaks. */
  breaks?: DayBreak[];
}

/**
 * Same shape as the Desk appointment_settings.working_hours column (shared/schema.ts), plus the optional breaks
 * list (#630) that only bookings read.
 */
export type WeeklyAvailability = Partial<Record<Weekday, DayHours>>;

export interface CalendarRecord {
  id: string;
  companyId: string;
  name: string;
  timezone: string;
  availability: WeeklyAvailability | null;
  /** Minimum gap in minutes between two confirmed appointments on this calendar. */
  bufferMinutes: number;
  /** Earliest bookable start is now plus this many minutes (#630, migration 0086). 0 means any future time. */
  minNoticeMinutes: number;
  /** Start times step by this many minutes (#630, 0086). Null steps by the booking's own length. */
  slotIntervalMinutes: number | null;
  /** Bumped on every owner edit, so a stale edit is refused (#630). */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewCalendar {
  name: string;
  timezone: string;
  availability: WeeklyAvailability | null;
  bufferMinutes: number;
  minNoticeMinutes: number;
  slotIntervalMinutes: number | null;
}

export interface AppointmentRecord {
  id: string;
  companyId: string;
  calendarId: string;
  conversationId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  statusReason: string | null;
  metadata: Record<string, unknown> | null;
  /** Starts at 1 and goes up on every status change or move (#630). A write that names an older version is refused. */
  version: number;
  /** Who cancelled the booking (#630). Set only when status is cancelled. */
  cancelledBy: CancelActor | null;
  cancelledAt: Date | null;
  /** The staff member (users.id) the booking is with (#630). Null for a calendar-only booking. */
  staffUserId: string | null;
  /** Price worked out on the server from the service catalogue (#630), in cents. Null when no service was named. */
  priceCents: number | null;
  /** ISO 4217 code for priceCents. Set exactly when priceCents is. */
  currency: string | null;
  /** The catalogue service that priced the booking (business_services.id, migration 0053). Null without a service. */
  serviceId: string | null;
  /** The service's version when the booking was made. Set exactly when serviceId is; never changes afterwards. */
  serviceVersion: number | null;
  /** Recurring cleans (#706/#630): the series this visit belongs to, and its place in it (1 first). */
  seriesId: string | null;
  seriesIndex: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Who cancelled a booking (#630, migration 0052). */
export const CANCEL_ACTORS = ["customer", "owner", "system"] as const;
export type CancelActor = (typeof CANCEL_ACTORS)[number];

export interface NewAppointment {
  calendarId: string;
  conversationId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  metadata: Record<string, unknown> | null;
  /** Optional on input so older callers still compile. Missing means null. */
  staffUserId?: string | null;
  priceCents?: number | null;
  currency?: string | null;
  serviceId?: string | null;
  serviceVersion?: number | null;
  /** Recurring cleans (#706/#630, 0088): the series and the visit's place in it, 1 first. Both or neither. */
  seriesId?: string | null;
  seriesIndex?: number | null;
}

/** One row of the business service catalogue (business_services, migration 0046), as bookings read it (#630). */
export interface CatalogueService {
  id: string;
  companyId: string;
  pricingMode: "fixed" | "hourly";
  rateCents: number;
  currency: string;
  durationMinutes: number;
  active: boolean;
  /** business_services.version when it was read. Stored on the booking as serviceVersion. */
  version: number;
}

export interface ReminderRecord {
  id: string;
  companyId: string;
  appointmentId: string;
  channel: ReminderChannel;
  sendAt: Date;
  status: ReminderStatus;
  createdAt: Date;
}

export interface NewReminder {
  appointmentId: string;
  channel: ReminderChannel;
  sendAt: Date;
}

export interface Interval {
  start: Date;
  end: Date;
}

/**
 * One staff member's own weekly hours (#630, migration 0055), in their own timezone. With a row, a booking with that
 * person must fit these hours as well as the calendar's. Without one, only the calendar's hours apply.
 */
export interface StaffHoursRecord {
  companyId: string;
  staffUserId: string;
  timezone: string;
  availability: WeeklyAvailability;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewStaffHours {
  timezone: string;
  availability: WeeklyAvailability;
}

/**
 * A short hold on a time while a customer finishes booking (#630, Scheduled hold(), table chatbot_booking_holds from
 * 0052). Live while releasedAt is null and expiresAt is in the future. A live hold blocks the time for everyone else
 * on its calendar and for its staff member; the booking made with it releases it.
 */
export interface HoldRecord {
  id: string;
  companyId: string;
  calendarId: string;
  staffUserId: string | null;
  startsAt: Date;
  endsAt: Date;
  expiresAt: Date;
  releasedAt: Date | null;
  createdAt: Date;
}

export interface NewHold {
  calendarId: string;
  staffUserId: string | null;
  startsAt: Date;
  endsAt: Date;
  expiresAt: Date;
}

/** Leave, a day off or other blocked time for one staff member (#630, migration 0055). Always blocks. */
export interface TimeOffRecord {
  id: string;
  companyId: string;
  staffUserId: string;
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
  createdAt: Date;
}

export interface NewTimeOff {
  staffUserId: string;
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
}
