/**
 * Express router for bookings and booking-assistant settings. Port of the Commerce Crew chatbot-booking
 * extension's booking runtime (Appointment model and BookingRuntime) as HTTP. The PHP controller only
 * served an index view, so the CRUD routes here are new and follow the Desk chatbot router's style.
 *
 * Tenancy: the company id comes only from the injected getCompanyId function (default: res.locals.companyId,
 * set by the company-scope middleware). Bodies, queries and params are never read for tenancy, and every
 * schema is strict, so a companyId anywhere in the request is rejected with 400.
 *
 * Off by default. The router answers 404 to every request unless ENABLE_CHATBOT_BOOKING_ROUTES is "true".
 */
import { createHash } from "node:crypto";
import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { SharedRateLimiter } from "../widget/rate-limit-store.ts";
import { isCompanyId } from "../../../infrastructure/database/tenant-context.ts";
import {
  BOOKING_ROUTES,
  type BookingService,
  type BookingListQuery,
  type BookingUpdateInput,
  type BookingWriteContext,
  type NewBookingInput,
} from "./contract.ts";
import {
  availabilityQuery,
  bookingIdParam,
  cancelBookingBody,
  createBookingBody,
  createHoldBody,
  holdIdParam,

  createBookingSeriesBody,
  cancelBookingSeriesBody,
  seriesIdParam,
  listBookingsQuery,
  updateAssistantSettingsBody,
  updateBookingBody,
} from "./schemas.ts";

export { BOOKING_ROUTES };

export const BOOKING_ROUTES_FLAG = "ENABLE_CHATBOT_BOOKING_ROUTES";
/** Staff reservation abuse protection, independent from commercial usage limits. */
export const BOOKING_HOLD_RATE_POLICY = Object.freeze({ limit: 12, windowMs: 10 * 60_000 });

/** Reads the flag. Anything other than the literal string "true" leaves the routes off. */
export function bookingRoutesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[BOOKING_ROUTES_FLAG] === "true";
}

export interface BookingRouterDeps {
  service: BookingService;
  /** Verifies the caller. Must answer 401 when the caller is not authenticated. */
  authenticate: RequestHandler;
  /**
   * Returns the company id the caller is scoped to. Defaults to res.locals.companyId. Anything that is
   * not a UUID is treated as no scope (403).
   */
  getCompanyId?: (req: Request, res: Response) => unknown;
  /**
   * Role check, shaped like requireRole in server/middleware/auth.ts. Without it every request is refused
   * with 403 (deny by default). The mount always supplies it.
   */
  requireRole?: (...roles: string[]) => RequestHandler;
  /** Live current native owner/admin membership for hold and recurring booking commands. */
  requireBookingOwnerAccess?: RequestHandler;
  /** Environment for the flag. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /**
   * Who is calling, for repeat-request keys (#630). Defaults to the verified user id that authentication puts
   * on req.user or req.userId. Returns null when there is none.
   */
  getActorId?: (req: Request) => string | null;
  /** Required for new holds. Staff burst protection; storage also enforces a durable company-wide live-hold ceiling. */
  holdRateLimiter?: SharedRateLimiter;
}

function defaultGetActorId(req: Request): string | null {
  const r = req as Request & { user?: { id?: unknown }; userId?: unknown };
  const id = r.user?.id ?? r.userId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

const READ_ROLES = ["admin", "manager", "agent"];
const WRITE_ROLES = ["admin", "manager", "agent"];
const SETTINGS_ROLES = ["admin", "manager"];

const defaultGetCompanyId = (_req: Request, res: Response): unknown => res.locals.companyId;
/** Used when no requireRole is supplied: refuses every request after authentication (deny by default). */
const denyAll = (): RequestHandler => (_req, res) => {
  res.status(403).json({ error: "Role check not configured" });
};

/**
 * Builds the settings response. The stored Calendly token is removed from whatever the service returned, and
 * the response reports only whether one is set. Done here, not in the service, so a service that returns the
 * token still cannot send it over HTTP.
 */
function toSettingsResponse(settings: object): Record<string, unknown> {
  const { calendlyAccessToken, calendlyAccessTokenSet, ...rest } = settings as Record<string, unknown>;
  return { ...rest, hasCalendlyToken: Boolean(calendlyAccessToken) || calendlyAccessTokenSet === true };
}

/** Duck-typed rule error: a numeric status in 4xx and a message, as the bookings module throws. */
function ruleError(err: unknown): { status: number; message: string } | null {
  if (typeof err !== "object" || err === null) return null;
  const { status, message } = err as { status?: unknown; message?: unknown };
  if (typeof status !== "number" || status < 400 || status > 499) return null;
  if (typeof message !== "string") return null;
  return { status, message };
}

type ScopedHandler = (req: Request, res: Response, companyId: string) => Promise<void>;

export function createBookingRouter(deps: BookingRouterDeps): Router {
  const router = Router();

  if (!bookingRoutesEnabled(deps.env ?? process.env)) {
    router.use((_req, res) => {
      res.status(404).json({ error: "Not found" });
    });
    return router;
  }

  const { service, authenticate } = deps;
  const getCompanyId = deps.getCompanyId ?? defaultGetCompanyId;
  const roles: (...allowed: string[]) => RequestHandler = deps.requireRole ?? denyAll;
  const ownerAccess = deps.requireBookingOwnerAccess ?? denyAll();
  const getActorId = deps.getActorId ?? defaultGetActorId;

  /** Idempotency-Key header and caller, for create, move and cancel. The bookings module validates both. */
  function writeContext(req: Request, expectedVersion?: number): BookingWriteContext {
    const key = req.get("Idempotency-Key");
    const actorId = getActorId(req);
    return {
      idempotencyKey: key === undefined ? undefined : key,
      actor: actorId === null ? undefined : `user:${actorId}`,
      expectedVersion,
    };
  }
  const jsonBody = express.json({ limit: "16kb" });

  /**
   * Order: authenticate (401), company scope (403), role (403), JSON body, then the handler. The handler
   * runs only after all of those pass. Async rejections are caught here, since Express 4 does not forward them.
   */
  function guard(allowedRoles: string[], handler: ScopedHandler, withBody: boolean, ownerOnly = false, ownerForHold = false): RequestHandler[] {
    const scoped: RequestHandler = (req, res, next: NextFunction) => {
      const companyId = getCompanyId(req, res);
      if (!isCompanyId(companyId)) {
        res.status(403).json({ error: "Company scope required" });
        return;
      }
      handler(req, res, companyId).catch((err: unknown) => {
        const mapped = ruleError(err);
        if (mapped) {
          res.status(mapped.status).json({ error: mapped.message });
          return;
        }
        next(err);
      });
    };
    const roleAccess = roles(...allowedRoles);
    const chain: RequestHandler[] = [authenticate];
    if (!ownerForHold) chain.push(ownerOnly ? ownerAccess : roleAccess);
    if (withBody) chain.push(jsonBody);
    // Select the authority rule from the bounded JSON shape before any write. An actual owner may have a
    // non-admin platform role; ordinary bookings retain their existing role rule.
    if (ownerForHold) chain.push((req, res, next) => {
      const hasHold = req.body && typeof req.body === "object" && Object.hasOwn(req.body, "holdId");
      (hasHold ? ownerAccess : roleAccess)(req, res, next);
    });
    chain.push(scoped);
    return chain;
  }

  function parseId(req: Request): string | null {
    const parsed = bookingIdParam.safeParse(req.params.id);
    return parsed.success ? parsed.data : null;
  }

  const invalidId = (res: Response) => {
    res.status(400).json({ error: "Invalid id" });
  };
  const invalidInput = (res: Response, issues: unknown) => {
    res.status(400).json({ error: "Invalid input", issues });
  };

  router.get(
    "/calendars",
    ...guard(READ_ROLES, async (req, res, companyId) => {
      if (Object.keys(req.query).length !== 0) { invalidInput(res, [{ message: "Calendar discovery accepts no query parameters" }]); return; }
      if (!service.listCalendars) { res.status(503).json({ error: "Calendar discovery unavailable" }); return; }
      res.json({ data: await service.listCalendars(companyId) });
    }, false),
  );

  router.get(
    "/availability",
    ...guard(READ_ROLES, async (req, res, companyId) => {
      const parsed = availabilityQuery.safeParse(req.query);
      if (!parsed.success) { invalidInput(res, parsed.error.issues); return; }
      if (!service.getAvailability) { res.status(503).json({ error: "Availability unavailable" }); return; }
      const { calendar_id, ...query } = parsed.data;
      // Explicitly narrow the transformed Zod number output (which may infer as optional).
      if (typeof calendar_id !== "number" || !Number.isSafeInteger(calendar_id) || calendar_id < 1) {
        invalidInput(res, [{ message: "Invalid calendar id" }]); return;
      }
      res.json(await service.getAvailability(companyId, { ...query, calendar_id }));
    }, false),
  );

  router.get(
    "/bookings",
    ...guard(READ_ROLES, async (req, res, companyId) => {
      const parsed = listBookingsQuery.safeParse(req.query);
      if (!parsed.success) {
        invalidInput(res, parsed.error.issues);
        return;
      }
      const q = parsed.data;
      const query: BookingListQuery = {
        calendarId: q.calendar_id,
        status: q.status,
        from: q.from,
        to: q.to,
        limit: q.limit ?? 50,
        offset: q.offset ?? 0,
      };
      res.json({ data: await service.listBookings(companyId, query), limit: query.limit, offset: query.offset });
    }, false),
  );

  router.post(
    "/bookings",
    ...guard(WRITE_ROLES, async (req, res, companyId) => {
      const parsed = createBookingBody.safeParse(req.body);
      if (!parsed.success) {
        invalidInput(res, parsed.error.issues);
        return;
      }
      const input: NewBookingInput = parsed.data;
      if (input.holdId !== undefined) {
        if (!getActorId(req)) { res.status(403).json({ error: "Verified staff identity required" }); return; }
        if (!service.holdSlot || !service.releaseHold) { res.status(503).json({ error: "Booking holds unavailable" }); return; }
      }
      res.status(201).json(await service.createBooking(companyId, input, writeContext(req)));
    }, true, false, true),
  );

  router.post(
    "/holds",
    ...guard(WRITE_ROLES, async (req, res, companyId) => {
      const actor = getActorId(req);
      if (!actor) { res.status(403).json({ error: "Verified staff identity required" }); return; }
      const parsed = createHoldBody.safeParse(req.body);
      if (!parsed.success) { invalidInput(res, parsed.error.issues); return; }
      if (!service.holdSlot || !service.releaseHold || !deps.holdRateLimiter) {
        res.status(503).json({ error: "Booking holds unavailable" }); return;
      }
      // Only a verified staff actor can acquire a slot; key stays opaque and scoped to company.
      const key = "booking-hold:" + createHash("sha256").update(actor).digest("hex");
      let admission;
      try { admission = await deps.holdRateLimiter.take(companyId, key); }
      catch { res.status(503).json({ error: "Booking holds temporarily unavailable" }); return; }
      if (!admission.allowed) {
        res.set("Retry-After", String(admission.retryAfterSeconds));
        res.status(429).json({ error: "Too many temporary reservations. Try again shortly." }); return;
      }
      res.status(201).json(await service.holdSlot(companyId, parsed.data));
    }, true, true),
  );

  router.post(
    "/holds/:id/release",
    ...guard(WRITE_ROLES, async (req, res, companyId) => {
      if (!getActorId(req)) { res.status(403).json({ error: "Verified staff identity required" }); return; }
      const id = holdIdParam.safeParse(req.params.id);
      if (!id.success) return invalidId(res);
      if (Object.keys(req.query).length || (req.body !== undefined &&
          (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length))) {
        invalidInput(res, [{ message: "Release accepts no input" }]); return;
      }
      if (!service.releaseHold) { res.status(503).json({ error: "Booking holds unavailable" }); return; }
      if (!(await service.releaseHold(companyId, id.data))) {
        res.status(404).json({ error: "Live hold not found" }); return;
      }
      res.json({ released: true });
    }, true, true),
  );

  router.get(
    "/bookings/:id",
    ...guard(READ_ROLES, async (req, res, companyId) => {
      const id = parseId(req);
      if (!id) return invalidId(res);
      const booking = await service.getBooking(companyId, id);
      if (!booking) {
        res.status(404).json({ error: "Booking not found" });
        return;
      }
      res.json(booking);
    }, false),
  );

  router.patch(
    "/bookings/:id",
    ...guard(WRITE_ROLES, async (req, res, companyId) => {
      const id = parseId(req);
      if (!id) return invalidId(res);
      const parsed = updateBookingBody.safeParse(req.body);
      if (!parsed.success) {
        invalidInput(res, parsed.error.issues);
        return;
      }
      const { expectedVersion, ...patch }: BookingUpdateInput & { expectedVersion?: number } = parsed.data;
      const updated = await service.updateBooking(companyId, id, patch, writeContext(req, expectedVersion));
      if (!updated) {
        res.status(404).json({ error: "Booking not found" });
        return;
      }
      res.json(updated);
    }, true),
  );

  router.post(
    "/bookings/:id/cancel",
    ...guard(WRITE_ROLES, async (req, res, companyId) => {
      const id = parseId(req);
      if (!id) return invalidId(res);
      const parsed = cancelBookingBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        invalidInput(res, parsed.error.issues);
        return;
      }
      const cancelled = await service.cancelBooking(
        companyId,
        id,
        parsed.data.reason ?? null,
        writeContext(req, parsed.data.expectedVersion),
      );
      if (!cancelled) {
        res.status(404).json({ error: "Booking not found" });
        return;
      }
      res.json(cancelled);
    }, true),
  );

  // Repeating clean writes are owner/manager operations, never ambient agent writes.
  router.post("/series", ...guard(SETTINGS_ROLES, async (req, res, companyId) => {
    const parsed = createBookingSeriesBody.safeParse(req.body);
    if (!parsed.success) return invalidInput(res, parsed.error.issues);
    if (Object.keys(req.query).length) return invalidInput(res, [{ message: "No query parameters accepted" }]);
    const write = writeContext(req);
    if (!write.actor) { res.status(403).json({ error: "Verified actor required" }); return; }
    if (!write.idempotencyKey) return invalidInput(res, [{ message: "Idempotency-Key is required" }]);
    if (!service.createSeries) { res.status(503).json({ error: "Repeating bookings unavailable" }); return; }
    res.status(201).json(await service.createSeries(companyId, parsed.data, write));
  }, true, true));

  router.get("/series/:id", ...guard(SETTINGS_ROLES, async (req, res, companyId) => {
    const parsed = seriesIdParam.safeParse(req.params.id);
    if (!parsed.success) return invalidId(res);
    if (Object.keys(req.query).length) return invalidInput(res, [{ message: "No query parameters accepted" }]);
    if (!service.getSeries) { res.status(503).json({ error: "Repeating bookings unavailable" }); return; }
    const series = await service.getSeries(companyId, parsed.data);
    if (!series) { res.status(404).json({ error: "Repeating booking not found" }); return; }
    res.json(series);
  }, false, true));

  router.post("/series/:id/cancel", ...guard(SETTINGS_ROLES, async (req, res, companyId) => {
    const id = seriesIdParam.safeParse(req.params.id);
    if (!id.success) return invalidId(res);
    if (Object.keys(req.query).length) return invalidInput(res, [{ message: "No query parameters accepted" }]);
    const parsed = cancelBookingSeriesBody.safeParse(req.body);
    if (!parsed.success) return invalidInput(res, parsed.error.issues);
    if (!getActorId(req)) { res.status(403).json({ error: "Verified actor required" }); return; }
    if (!service.cancelSeries) { res.status(503).json({ error: "Repeating bookings unavailable" }); return; }
    const series = await service.cancelSeries(companyId, id.data, parsed.data);
    if (!series) { res.status(404).json({ error: "Repeating booking not found" }); return; }
    res.json(series);
  }, true, true));

  router.get(
    "/booking-settings",
    ...guard(SETTINGS_ROLES, async (_req, res, companyId) => {
      res.json(toSettingsResponse(await service.getAssistantSettings(companyId)));
    }, false),
  );

  router.patch(
    "/booking-settings",
    ...guard(SETTINGS_ROLES, async (req, res, companyId) => {
      const parsed = updateAssistantSettingsBody.safeParse(req.body);
      if (!parsed.success) {
        invalidInput(res, parsed.error.issues);
        return;
      }
      res.json(toSettingsResponse(await service.updateAssistantSettings(companyId, parsed.data)));
    }, true),
  );

  return router;
}
