import type { Express, RequestHandler, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuthRequest } from '../../middleware/auth';
import { getCompanyScope, CompanyScopeError } from '../../middleware/company-scope.ts';
import { withTenant } from '../../infrastructure/database/tenant-context.ts';
import { bookingQueries } from '../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { ChatbotError } from '../../modules/chatbot/chatbot-scope.ts';
import { validateCalendarUpdate } from '../../modules/chatbot/bookings/validation.ts';

type BookingExecutor = Parameters<typeof bookingQueries.calendarById>[0];
type CalendarRow = Awaited<ReturnType<typeof bookingQueries.calendarById>>[number];
type ScopedOperation = (db: BookingExecutor, company: string, calendarId: string, req: AuthRequest) => Promise<unknown>;

function invalid(): never { throw new ChatbotError('Invalid calendar settings request', 400); }
function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return invalid();
  return value as Record<string, unknown>;
}
function noQuery(req: AuthRequest): void { if (Object.keys(req.query).length) invalid(); }
function calendarNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value)) return invalid();
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= 2147483647 ? n : invalid();
}

/** What the owner settings screen reads (#630). The id is the calendar number the booking screens use. */
function view(row: CalendarRow, id: number) {
  return {
    id,
    name: row.name,
    timezone: row.timezone,
    availability: row.availability ?? null,
    bufferMinutes: row.bufferMinutes,
    minNoticeMinutes: row.minNoticeMinutes,
    slotIntervalMinutes: row.slotIntervalMinutes ?? null,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Native owner settings for a booking calendar (#630, Scheduled donor: owner-edited weekly hours and minimum notice).
 * Owners and admins read and replace a calendar's name, timezone, weekly hours with breaks, buffer and minimum notice.
 * An edit carries the version it was made from, so an edit from an old screen is refused (409) instead of silently
 * overwriting a newer one. Existing bookings are never moved or cancelled by a change.
 */
export function registerCalendarSettingsRoutes(app: Express, deps: { pool: Pool; authenticate: RequestHandler }): void {
  const path = '/api/desk/business/booking-calendars/:calendarNumber/settings';
  const scoped = (operation: ScopedOperation): RequestHandler => async (req: AuthRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = req.userId;
    if (typeof actor !== 'string' || !actor || req.user?.id !== actor) { res.status(401).json({ error: 'Authentication required' }); return; }
    try {
      const company = getCompanyScope(req);
      const number = calendarNumber(req.params.calendarNumber);
      const data = await withTenant(deps.pool, company, async client => {
        const role = (await client.query<{ role: unknown }>('SELECT public.business_actor_role($1,$2) AS role', [company, actor])).rows[0]?.role;
        if (role !== 'owner' && role !== 'admin') throw new ChatbotError('Business administrator required', 403);
        const db = drizzle(client as PoolClient);
        const id = (await bookingQueries.calendarIdByNumber(db, company, number))[0]?.id;
        if (!id) throw new ChatbotError('Calendar not found', 404);
        return operation(db, company, id, req);
      }, { appRole: 'desk_app' });
      res.json({ data });
    } catch (error) {
      if (error instanceof CompanyScopeError) { res.status(403).json({ error: 'Company scope required' }); return; }
      if (error instanceof ChatbotError && error.status >= 400 && error.status < 500) {
        const issues = (error as { issues?: unknown }).issues;
        res.status(error.status).json(Array.isArray(issues) ? { error: error.message, issues } : { error: error.message });
        return;
      }
      res.status(500).json({ error: 'Calendar settings unavailable' });
    }
  };

  app.get(path, deps.authenticate, scoped(async (db, co, id, req) => {
    noQuery(req);
    if (req.body !== undefined && Object.keys(plain(req.body)).length) invalid();
    const row = (await bookingQueries.calendarById(db, co, id))[0];
    if (!row) throw new ChatbotError('Calendar not found', 404);
    return view(row, row.calendarNumber);
  }));

  app.put(path, deps.authenticate, scoped(async (db, co, id, req) => {
    noQuery(req);
    const { calendar, expectedVersion } = validateCalendarUpdate(plain(req.body));
    const rows = await bookingQueries.updateCalendarAtVersion(db, co, id, calendar, expectedVersion, new Date());
    if (rows.length !== 1) throw new ChatbotError('Calendar settings changed, reload and try again', 409);
    return view(rows[0]!, rows[0]!.calendarNumber);
  }));
}
