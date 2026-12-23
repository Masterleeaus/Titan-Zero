/**
 * Input schemas for the booking routes. Every object is .strict(), so a companyId in the body, the query
 * or the params is rejected with 400 rather than dropped. Tenancy comes only from the injected company
 * resolver in router.ts.
 */
import { z } from "zod";

const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const MAX_METADATA_JSON = 8192;

export const bookingIdParam = z.string().regex(ID_PATTERN);

/** ISO 8601 with an explicit offset or Z. Local times are rejected so the slot is unambiguous. */
const isoInstant = z.string().trim().datetime({ offset: true, message: "must be ISO 8601 with offset or Z" });

const writableStatus = z.enum(["confirmed", "waitlisted"]);

const metadata = z
  .record(z.string().min(1).max(64), z.unknown())
  .refine((value) => JSON.stringify(value).length <= MAX_METADATA_JSON, {
    message: `metadata must serialise to at most ${MAX_METADATA_JSON} characters`,
  });

const endAfterStart = (value: { startsAt?: string; endsAt?: string }) =>
  value.startsAt === undefined || value.endsAt === undefined
    ? true
    : Date.parse(value.endsAt) > Date.parse(value.startsAt);

const endAfterStartMessage = { message: "endsAt must be after startsAt", path: ["endsAt"] };

const createShape = {
  calendarId: z.number().int().positive(),
  /** A service from the business catalogue (#630). The price comes from it on the server; no price field exists. */
  serviceId: z.string().uuid().optional(),
  /** users.id of the staff member (#630). Must be an active member of the company. */
  staffUserId: z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/).optional(),
  startsAt: isoInstant,
  endsAt: isoInstant,
  status: writableStatus.optional(),
  metadata: metadata.optional(),
  holdId: z.string().uuid().optional(),
};

export const createHoldBody = z.object({
  calendarId: z.number().int().positive(),
  staffUserId: z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/).optional(),
  startsAt: isoInstant,
  endsAt: isoInstant,
  ttlSeconds: z.number().int().min(60).max(1800).optional(),
}).strict().refine(endAfterStart, endAfterStartMessage);

export const holdIdParam = z.string().uuid();

export const createBookingBody = z
  .object(createShape)
  .strict()
  .refine(endAfterStart, endAfterStartMessage)
  .refine(value => value.holdId === undefined || value.status !== "waitlisted", {
    message: "holdId can only confirm a booking", path: ["holdId"],
  })
  .transform((value) => ({ ...value, status: value.status ?? ("confirmed" as const), metadata: value.metadata ?? {} }));

export const createBookingSeriesBody = z.object({
  ...createShape,
  holdId: z.never().optional(),
  status: z.literal("confirmed").optional(),
  repeatEvery: z.enum(["week", "fortnight", "four_weeks"]),
  repeatCount: z.number().int().min(2).max(26),
}).strict().refine(endAfterStart, endAfterStartMessage)
  .refine(v => (v.repeatCount - 1) * ({ week: 7, fortnight: 14, four_weeks: 28 }[v.repeatEvery]) <= 364, {
    message: "The last visit must start within 364 days of the first", path: ["repeatCount"],
  }).transform(value => ({ ...value, status: "confirmed" as const, metadata: value.metadata ?? {} }));

export const seriesIdParam = z.string().uuid();
export const cancelBookingSeriesBody = z.object({
  fromVisit: z.number().int().min(1).max(26),
  expectedVisits: z.array(z.object({ id: bookingIdParam, version: z.number().int().positive() }).strict()).min(1).max(26),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict().refine(v => new Set(v.expectedVisits.map(x => x.id)).size === v.expectedVisits.length, {
  message: "Expected visits must be unique", path: ["expectedVisits"],
});

export const updateBookingBody = z
  .object({
    startsAt: isoInstant.optional(),
    endsAt: isoInstant.optional(),
    status: writableStatus.optional(),
    metadata: metadata.optional(),
    /** The version last read (#630). A booking changed since then is refused with 409. */
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "at least one field is required" })
  .refine(endAfterStart, endAfterStartMessage);

export const cancelBookingBody = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
    /** The version last read (#630). A booking changed since then is refused with 409. */
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

// Query values arrive as strings; reject arrays, empty values and implicit coercions.
const positiveQueryInt = (max: number) => z.string().regex(/^[1-9][0-9]*$/)
  .transform(Number).pipe(z.number().int().min(1).max(max));

export const availabilityQuery = z.object({
  calendar_id: positiveQueryInt(Number.MAX_SAFE_INTEGER),
  from: isoInstant,
  to: isoInstant,
  service_id: z.string().uuid(),
  staff_user_id: z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/).optional(),
  duration_minutes: positiveQueryInt(480).pipe(z.number().min(5)).optional(),
}).strict().refine(value => {
  const span = Date.parse(value.to) - Date.parse(value.from);
  return span > 0 && span <= 31 * 24 * 60 * 60 * 1000;
}, { message: "Availability range must be positive and at most 31 days" });

export const listBookingsQuery = z
  .object({
    calendar_id: z.coerce.number().int().positive().optional(),
    status: z.enum(["confirmed", "waitlisted", "cancelled", "all"]).optional(),
    from: isoInstant.optional(),
    to: isoInstant.optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export const updateAssistantSettingsBody = z
  .object({
    calendlyAccessToken: z.string().trim().min(1).max(512).nullable().optional(),
    bookingAssistantConditions: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "at least one field is required" });

export type CreateBookingBody = z.infer<typeof createBookingBody>;
export type UpdateBookingBody = z.infer<typeof updateBookingBody>;
export type CancelBookingBody = z.infer<typeof cancelBookingBody>;
export type ListBookingsQuery = z.infer<typeof listBookingsQuery>;
export type UpdateAssistantSettingsBody = z.infer<typeof updateAssistantSettingsBody>;
