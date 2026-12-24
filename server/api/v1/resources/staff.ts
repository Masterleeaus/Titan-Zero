/** /api/v1 staff, their own hours and their time off (#1407 plan item 7, slice 1). Read only, for the business's
 * current owner or admin, over the same functions and tables as /api/desk/business/staff*: business_list_staff
 * (0050) for the directory, chatbot_booking_staff_is_active (0052) for the staff check, and the 0056 hours and
 * time-off tables. Names and roles only: no email, phone or login field. Setting hours and adding or removing
 * time off stay on the Settings routes for now. */
import { z } from 'zod';
import { invalid, listQuery, pageOf, readPage, type V1Route } from '../kernel.ts';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';

const MAX_TIME_OFF_DAYS = 366;
const staffUserId = z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/);
const staffParams = z.object({ staffUserId }).strict();
const instant = z.string().datetime({ offset: true });
const timestamp = z.string();

export const staffRecord = z.object({ id: z.string(), name: z.string(), companyId: z.string().uuid(), role: z.enum(['owner', 'admin', 'member']) }).strict();
export const staffHoursRecord = z.object({
  staffUserId: z.string(),
  /** Null when only the calendar's hours apply to this person. */
  hours: z.object({
    timezone: z.string(), availability: z.record(z.string(), z.unknown()), version: z.number().int(), generation: z.string().uuid(),
    createdAt: timestamp, updatedAt: timestamp,
  }).strict().nullable(),
}).strict();
export const timeOffRecord = z.object({
  id: z.string(), staffUserId: z.string(), startsAt: timestamp, endsAt: timestamp, reason: z.string().nullable(), createdAt: timestamp,
}).strict();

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
    query: listQuery.extend({ search: z.string().trim().max(100).optional() }).strict(), response: staffRecord, list: true,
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
    params: staffParams, response: staffHoursRecord,
    run: async (db, co, input) => {
      const staff = id(input.params.staffUserId);
      if (!(await activeStaff(db, co, staff))) return null;
      const row = (await db.query<Record<string, unknown>>(`SELECT timezone,availability,version,generation::text AS generation,created_at AS "createdAt",updated_at AS "updatedAt"
        FROM chatbot_booking_staff_hours WHERE company_id=$1 AND staff_user_id=$2 LIMIT 1`, [co, staff])).rows[0];
      return staffHoursRecord.parse({ staffUserId: staff, hours: row ? { ...row, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) } : null });
    },
  },
  {
    method: 'get', path: '/staff/:staffUserId/time-off', operationId: 'listStaffTimeOff', tag: 'Staff',
    summary: 'A staff member\'s time off overlapping from to to (at most 366 days), earliest first (owner or admin)',
    params: staffParams, query: listQuery.extend({ from: instant, to: instant }).strict(), response: timeOffRecord, list: true,
    run: async (db, co, input) => {
      const staff = id(input.params.staffUserId);
      const from = new Date(id(input.query.from)), to = new Date(id(input.query.to));
      const span = to.getTime() - from.getTime();
      if (!(span > 0) || span > MAX_TIME_OFF_DAYS * 86400000) invalid('INVALID_REQUEST', 'Send a from before to, at most 366 days apart.');
      if (!(await activeStaff(db, co, staff))) return null;
      const { limit, offset } = readPage(input.query);
      const rows = (await db.query<Record<string, unknown>>(`SELECT id,staff_user_id AS "staffUserId",starts_at AS "startsAt",ends_at AS "endsAt",reason,created_at AS "createdAt"
        FROM chatbot_booking_staff_time_off WHERE company_id=$1 AND staff_user_id=$2 AND starts_at<$3 AND ends_at>$4
        ORDER BY starts_at,id LIMIT $5 OFFSET $6`, [co, staff, to, from, limit, offset])).rows;
      return pageOf(rows.map(r => timeOffRecord.parse({ ...r, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), createdAt: iso(r.createdAt) })), limit, offset);
    },
  },
]);
