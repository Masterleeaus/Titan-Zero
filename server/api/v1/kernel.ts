/**
 * Internal API v1 kernel (#1407). One way to declare a route: its role, its input
 * schemas and its response schema. The same declaration serves the request and the
 * OpenAPI document, so the contract cannot drift from the handler.
 *
 * Requests reuse businessHandler: session sign-in, the company taken from the token,
 * the owner/admin role check, one tenant transaction, the audit receipt and the
 * shared error mapping ({error, code}). v1 adds strict input checking, a stable
 * INVALID_REQUEST code, cursor lists ({data, nextCursor}) and Idempotency-Key.
 */
import type { Express, Request, RequestHandler, Response } from 'express';
import { z, type ZodType } from 'zod';
import { businessHandler, BusinessHttpError } from '../../modules/business/business-http.mjs';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';

export const API_V1_PREFIX = '/api/v1';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type V1Input = Readonly<{
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  idempotencyKey?: string;
  /** Runs fn only after the request's transaction has committed and a 2xx answer was sent. Use it for
   * notifications that must never describe a rolled-back write. A thrown error is ignored. */
  onCommit: (fn: () => void) => void;
}>;
export type V1Route = Readonly<{
  method: Method;
  /** Express-style path below /api/v1, for example /services/:serviceId. */
  path: string;
  operationId: string;
  summary: string;
  tag: string;
  params?: ZodType;
  query?: ZodType;
  body?: ZodType;
  /** Creates require a UUID Idempotency-Key header; an exact replay returns the first result. */
  idempotent?: boolean;
  /** Schema of one item; list routes return {data: item[], nextCursor}. */
  response: ZodType;
  list?: boolean;
  /** Needs a current paid plan (Assistant or Agent Teams); 402 PAID_PLAN_REQUIRED otherwise. */
  paidPlan?: boolean;
  /** Default: owner or admin of the business. 'member' admits any current member, including staff. */
  requiredRole?: 'owner' | 'member' | null;
  /** Sends Cache-Control: no-store, as the desk routes do for personal staff and settings reads. */
  noStore?: boolean;
  audit?: Readonly<{ action: string; resource?: (data: Record<string, unknown>, input: V1Input) => string; shouldAudit?: (data: Record<string, unknown>, input: V1Input) => boolean }>;
  run: (client: TenantQueryClient, companyId: string, input: V1Input, actor: string) => Promise<unknown>;
}>;

export const empty = z.object({}).strict();
export const uuid = z.string().uuid();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function invalid(code = 'INVALID_REQUEST', message = 'The request is not valid. Check the fields and try again.'): never {
  throw new BusinessHttpError(400, message, code);
}
function checked(schema: ZodType | undefined, value: unknown): Record<string, unknown> {
  const parsed = (schema ?? empty).safeParse(value ?? {});
  if (!parsed.success) invalid();
  return parsed.data as Record<string, unknown>;
}

/** Opaque list cursor. Today it carries an offset; callers must not read it. */
export const listQuery = z.object({
  limit: z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).optional(),
  cursor: z.string().min(1).max(200).optional(),
}).strict();
export function readPage(query: Record<string, unknown>): { limit: number; offset: number } {
  const limit = query.limit === undefined ? 25 : Number(query.limit);
  if (query.cursor === undefined) return { limit, offset: 0 };
  let offset: unknown;
  try { offset = JSON.parse(Buffer.from(String(query.cursor), 'base64url').toString('utf8'))?.o; } catch { offset = undefined; }
  if (!Number.isSafeInteger(offset) || (offset as number) < 1 || (offset as number) > 100000) invalid('INVALID_CURSOR', 'The list cursor is not valid. Start the list again.');
  return { limit, offset: offset as number };
}
export type Page<T> = Readonly<{ items: T[]; nextCursor: string | null }>;
/** A full page means there may be more; the last page can be empty. */
export function pageOf<T>(rows: T[], limit: number, offset: number): Page<T> {
  const next = offset + limit;
  return Object.freeze({ items: rows, nextCursor: rows.length === limit && next <= 100000 ? Buffer.from(JSON.stringify({ o: next })).toString('base64url') : null });
}

export type V1Deps = Readonly<{
  transact: <T>(companyId: string, work: (client: TenantQueryClient) => Promise<T>) => Promise<T>;
  authenticate: RequestHandler;
  rateLimit: RequestHandler;
  /** Checked on the same tenant connection after the role check, before any work. Must fail closed. */
  paidPlan?: (companyId: string, client: TenantQueryClient) => Promise<boolean>;
  log?: (error: unknown) => void;
}>;

type JsonBody = { data?: { items?: unknown; nextCursor?: unknown } } & Record<string, unknown>;
type MinimalResponse = { status(code: number): { json(body: JsonBody): unknown } };
function adapter(res: Response, list: boolean): MinimalResponse {
  // businessHandler only calls res.status(code).json(body).
  return { status: (code: number) => ({ json: (body: JsonBody) => {
    if (list && code === 200 && body?.data && Array.isArray(body.data.items))
      return res.status(200).json({ data: body.data.items, nextCursor: body.data.nextCursor ?? null });
    return res.status(code).json(body);
  } }) };
}

const committed = new WeakMap<Request, Array<() => void>>();

export function handlerFor(route: V1Route, deps: V1Deps): RequestHandler {
  const handler = businessHandler({
    transact: deps.transact,
    requiredRole: route.requiredRole ?? null,
    paidPlan: route.paidPlan ? (deps.paidPlan ?? (async () => false)) : null,
    action: route.audit?.action ?? null,
    resource: route.audit ? (route.audit.resource ?? ((data: Record<string, unknown>) => data.id as string)) : null,
    shouldAudit: route.audit?.shouldAudit ?? (() => true),
    log: deps.log ?? (() => {}),
    parse: (req: Request) => {
      let idempotencyKey: string | undefined;
      if (route.idempotent) {
        const key = req.header(IDEMPOTENCY_HEADER);
        if (typeof key !== 'string' || !UUID.test(key)) invalid('IDEMPOTENCY_KEY_REQUIRED', 'Send a new UUID in the Idempotency-Key header, and reuse it only to retry the same request.');
        idempotencyKey = key.toLowerCase();
      }
      const pending = committed.get(req);
      const onCommit = (fn: () => void) => { pending?.push(fn); };
      return Object.freeze({ params: checked(route.params, req.params), query: checked(route.query, req.query), body: checked(route.body, req.body), ...(idempotencyKey ? { idempotencyKey } : {}), onCommit });
    },
    run: route.run,
  });
  const run = handler as unknown as (req: Request, res: MinimalResponse) => Promise<unknown>;
  // The promise is returned so callers and tests can await the response; Express ignores it.
  return (async (req: Request, res: Response) => {
    if (route.noStore) res.setHeader('Cache-Control', 'no-store');
    const pending: Array<() => void> = [];
    committed.set(req, pending);
    try { await run(req, adapter(res, route.list === true)); } finally { committed.delete(req); }
    if (res.statusCode >= 200 && res.statusCode < 300) for (const fn of pending) { try { fn(); } catch { /* the committed write stays authoritative */ } }
  }) as RequestHandler;
}

export function mountV1Routes(app: Express, routes: readonly V1Route[], deps: V1Deps): void {
  for (const route of routes) app[route.method](API_V1_PREFIX + route.path, deps.authenticate, deps.rateLimit, handlerFor(route, deps));
}
