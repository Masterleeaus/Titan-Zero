/** /api/v1 staff, their own hours and their time off (#1407 plan item 7, slice 1). Read only, for the business's
 * current owner or admin, over the same functions and tables as /api/desk/business/staff*: business_list_staff
 * (0050) for the directory, chatbot_booking_staff_is_active (0052) for the staff check, and the 0056 hours and
 * time-off tables. Every answer is Cache-Control: no-store, like the Settings routes. Names and roles only, no
 * email, phone or login field; weekly hours only as the day fields the booking rules read; time off only as when,
 * never the reason. Setting hours and adding or removing time off stay on the Settings routes for now. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { invalid, listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';

const MAX_TIME_OFF_DAYS = 366;
/** Staff ids are canonical UUIDs, the same scope business_list_staff lists and visits can be assigned to. */
const staffParams = z.object({ staffUserId: uuid.transform(v => v.toLowerCase()) }).strict();
const instant = z.string().datetime({ offset: true });
const timestamp = z.string();
const clock = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** One day of weekly hours, exactly the fields the booking rules read (#630 validateWeeklyAvailability). */
const dayHours = z.object({
  enabled: z.boolean(), start: clock, end: clock,
  breaks: z.array(z.object({ start: clock, end: clock }).strict()).max(4).optional(),
}).strict();
const weeklyHours = z.object(Object.fromEntries(WEEKDAYS.map(day => [day, dayHours.optional()])) as Record<typeof WEEKDAYS[number], z.ZodOptional<typeof dayHours>>).strict();

export const staffRecord = z.object({ id: z.string().uuid(), name: z.string(), companyId: z.string().uuid(), role: z.enum(['owner', 'admin', 'member']) }).strict();
export const staffHoursRecord = z.object({
  staffUserId: z.string().uuid(),
  /** Null when only the calendar's hours apply to this person. version and generation are what a later edit sends back. */
  hours: z.object({ timezone: z.string(), weekly: weeklyHours, version: z.number().int(), generation: z.string().uuid() }).strict().nullable(),
}).strict();
/** When the person is away. The reason they gave stays on the Settings screen. */
export const timeOffRecord = z.object({ id: z.string(), staffUserId: z.string().uuid(), startsAt: timestamp, endsAt: timestamp }).strict();

/** Only the stored day fields the booking rules use; anything else stored in the JSON is left out. A stored
 * shape the rules could not read answers 503 rather than passing unknown data on. */
function projectWeekly(stored: unknown): z.infer<typeof weeklyHours> {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new BusinessHttpError(503, 'Staff hours need checking on the Settings screen.', 'STAFF_HOURS_UNAVAILABLE');
  const out: Record<string, unknown> = {};
  for (const day of WEEKDAYS) {
    const raw = (stored as Record<string, unknown>)[day];
    if (raw === undefined) continue;
    const d = (raw ?? {}) as Record<string, unknown>;
    const breaks = Array.isArray(d.breaks) ? d.breaks.map(b => ({ start: (b as Record<string, unknown>)?.start, end: (b as Record<string, unknown>)?.end })) : undefined;
    out[day] = { enabled: d.enabled, start: d.start, end: d.end, ...(breaks && breaks.length ? { breaks } : {}) };
  }
  const parsed = weeklyHours.safeParse(out);
  if (!parsed.success) throw new BusinessHttpError(503, 'Staff hours need checking on the Settings screen.', 'STAFF_HOURS_UNAVAILABLE');
  return parsed.data;
}

const id = (v: unknown) => v as string;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

/** Same check as the Settings routes: a current, active member of this business, or not found. */
async function activeStaff(db: TenantQueryClient, companyId: string, staff: string): Promise<boolean> {
  const row = (await db.query<{ active: unknown }>('SELECT public.chatbot_booking_staff_is_active($1,$2) AS active', [companyId, staff])).rows[0];
  return row?.active === true;
}

export const staffRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/staff', operationId: 'listStaff', tag: 'Staff', summary: 'List the business\'s current staff by name (owner or admin)',
    query: listQuery.extend({ search: z.string().trim().max(100).optional() }).strict(), response: staffRecord, list: true, noStore: true,
    run: async (db, co, input, actor) => {
      const { limit, offset } = readPage(input.query);
      const rows = (await db.query('SELECT id,name,"companyId",role FROM public.business_list_staff($1,$2,$3,$4,$5)',
        [co, actor, (input.query.search as string | undefined) ?? '', limit, offset])).rows;
      return pageOf(rows.map(r => staffRecord.parse(r)), limit, offset);
    },
  },
  {
    method: 'get', path: '/staff/:staffUserId/hours', operationId: 'getStaffHours', tag: 'Staff',
    summary: 'A staff member\'s own weekly hours, or null when only the calendar\'s hours apply (owner or admin)',
    params: staffParams, response: staffHoursRecord, noStore: true,
    run: async (db, co, input) => {
      const staff = id(input.params.staffUserId);
      if (!(await activeStaff(db, co, staff))) return null;
      const row = (await db.query<Record<string, unknown>>(`SELECT timezone,availability,version,generation::text AS generation
        FROM chatbot_booking_staff_hours WHERE company_id=$1 AND staff_user_id=$2 LIMIT 1`, [co, staff])).rows[0];
      return staffHoursRecord.parse({ staffUserId: staff, hours: row ? { timezone: row.timezone, weekly: projectWeekly(row.availability), version: row.version, generation: row.generation } : null });
    },
  },
  {
    method: 'get', path: '/staff/:staffUserId/time-off', operationId: 'listStaffTimeOff', tag: 'Staff',
    summary: 'A staff member\'s time off overlapping from to to (at most 366 days), earliest first (owner or admin)',
    params: staffParams, query: listQuery.extend({ from: instant, to: instant }).strict(), response: timeOffRecord, list: true, noStore: true,
    run: async (db, co, input) => {
      const staff = id(input.params.staffUserId);
      const from = new Date(id(input.query.from)), to = new Date(id(input.query.to));
      const span = to.getTime() - from.getTime();
      if (!(span > 0) || span > MAX_TIME_OFF_DAYS * 86400000) invalid('INVALID_REQUEST', 'Send a from before to, at most 366 days apart.');
      if (!(await activeStaff(db, co, staff))) return null;
      const { limit, offset } = readPage(input.query);
      const rows = (await db.query<Record<string, unknown>>(`SELECT id,staff_user_id AS "staffUserId",starts_at AS "startsAt",ends_at AS "endsAt"
        FROM chatbot_booking_staff_time_off WHERE company_id=$1 AND staff_user_id=$2 AND starts_at<$3 AND ends_at>$4
        ORDER BY starts_at,id LIMIT $5 OFFSET $6`, [co, staff, to, from, limit, offset])).rows;
      return pageOf(rows.map(r => timeOffRecord.parse({ ...r, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) })), limit, offset);
    },
  },
]);
