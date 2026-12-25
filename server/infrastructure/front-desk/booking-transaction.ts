/** #477: signed Front Desk create/reconcile, on the canonical booking authority.
 * Existing site connection and global transport nonce are locked/consumed in the
 * same PostgreSQL transaction as the tenant-scoped canonical appointment/receipt.
 * A fresh nonce plus the original durable key recovers an uncertain write.
 * No AI, local fallback, caller-supplied tenant, or second booking writer.
 */
import type { Express, RequestHandler } from 'express';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { assertCompanyId, DEFAULT_APP_ROLE } from '../database/tenant-context.ts';
import { emitBridgeEvent } from '../../connectors/bridge/event-bus.ts';
import { createBookingService } from '../../modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { ChatbotError } from '../../modules/chatbot/chatbot-scope.ts';
import { isBookingsEnabled } from '../../modules/chatbot/bookings/flags.ts';
import { BOOKING_CONTRACT, decodeSignedBookingCreate } from './booking-contract.ts';
import { lowerHeaders, signedHeaders, SITE_PATTERN, MAX_AI_REQUEST_BYTES } from './contract.ts';
import type { HttpAnswer } from './service.ts';

export const TZFD_BOOKING_PATH = '/api/tzfd/v1/bookings';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Env = Readonly<Record<string, string | undefined>>;
type Binding = { id: string; company_id: string; secret_ciphertext: string; booking_granted: boolean };
type Dependencies = {
  db: NodePgDatabase<Record<string, unknown>>;
  decrypt: (ciphertext: string) => string;
  env?: Env;
  clock?: () => number;
  bridgeEvent?: typeof emitBridgeEvent;
};
const json = (status: number, error: string): HttpAnswer => ({
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error }),
});
class BookingTransportError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

/** Optional deployment-controlled rollout filter, never a booking grant.
 * A malformed configured filter refuses every connection. The native durable per-pairing grant remains mandatory.
 */
export function bookingConnectionAllowed(id: string, env: Env): boolean {
  const configured = env.TZFD_BOOKING_CONNECTION_IDS?.split(',').map(value => value.trim().toLowerCase()) ?? [];
  return UUID.test(id) && configured.length > 0 && configured.length <= 1000 &&
    configured.every(value => UUID.test(value)) && configured.includes(id);
}

export function createSignedFrontDeskBooking({ db, decrypt, env = process.env, clock = Date.now, bridgeEvent = emitBridgeEvent }: Dependencies) {
  return async (raw: unknown, headers: Record<string, unknown>): Promise<HttpAnswer> => {
    if (!isBookingsEnabled(env) || env.TZFD_BOOKING_ENABLED !== 'true') return json(503, 'unavailable');
    if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > MAX_AI_REQUEST_BYTES) return json(400, 'bad_request');
    const h = lowerHeaders(headers), site = h['x-tzfd-site'] ?? '';
    if (!SITE_PATTERN.test(site) || h['x-tzfd-contract'] !== BOOKING_CONTRACT) return json(401, 'unauthorised');
    // The current schema grants its booking/nonce policy only to desk_app. Never
    // select a different or privileged role based on request data.
    if ((env.DESK_APP_DB_ROLE ?? DEFAULT_APP_ROLE) !== DEFAULT_APP_ROLE) return json(503, 'unavailable');
    const afterCommit: Array<Parameters<typeof emitBridgeEvent>> = [];
    try {
      const answer = await db.transaction(async tx => {
        await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
        // Owner-only lookup is necessary before the company is known. Lock the
        // current binding against revocation/re-pairing until booking commits.
        const found = await tx.execute<Binding>(sql`
          SELECT id::text, company_id::text, secret_ciphertext,
            COALESCE(booking_allowed AND booking_grant_paired_at=paired_at AND paired_at IS NOT NULL,false) AS booking_granted
          FROM tzfd_site_connections WHERE site_id = ${site} AND status = 'active' FOR UPDATE`);
        const binding = found.rows[0];
        if (found.rows.length !== 1 || !binding || binding.booking_granted !== true ||
            !UUID.test(binding.id) ||
            (env.TZFD_BOOKING_CONNECTION_IDS !== undefined && !bookingConnectionAllowed(binding.id, env)))
          throw new BookingTransportError(401, 'unauthorised');
        const companyId = assertCompanyId(binding.company_id);
        const secret = decrypt(binding.secret_ciphertext);
        const now = Math.floor(clock() / 1000);
        const decoded = decodeSignedBookingCreate(raw, headers, { site, secret }, now);
        if (decoded.ok === false) throw new BookingTransportError(decoded.status, decoded.error);
        // Share the existing site-wide nonce namespace with pairing/AI/plan transport.
        // The nonce is recorded before switching to the tenant role; any failed
        // booking rolls it back along with the canonical write and receipt.
        await tx.execute(sql`DELETE FROM tzfd_request_nonces WHERE site_id = ${site} AND expires_at <= ${new Date(now * 1000)}`);
        const nonce = await tx.execute(sql`
          INSERT INTO tzfd_request_nonces (site_id, nonce, expires_at)
          VALUES (${site}, ${decoded.nonce}, ${decoded.nonceExpiresAt})
          ON CONFLICT (site_id, nonce) DO NOTHING RETURNING nonce`);
        if (nonce.rows.length !== 1) throw new BookingTransportError(409, 'replayed');
        const role = await tx.execute(sql`SELECT rolname FROM pg_roles WHERE rolname = 'desk_app' AND NOT rolsuper AND NOT rolbypassrls`);
        if (role.rows.length !== 1) throw new BookingTransportError(503, 'unavailable');
        await tx.execute(sql`SET LOCAL ROLE desk_app`);
        await tx.execute(sql`SELECT set_config('app.company_id', ${companyId}, true)`);
        // The storage's nested transactions are savepoints, not independent
        // pool transactions. The sole canonical writer retains price/slot/ledger checks.
        const service = createBookingService({
          storage: createDrizzleBookingStorage({ db: tx, lockCatalogueForTransaction: true }),
          requireExactCatalogueDuration: true,
          enabled: true, now: () => new Date(clock()),
          bridgeEvent: (...args) => { afterCommit.push(args); },
          // No new customer messaging consent is asserted by this transport.
        });
        const booking = await service.book(companyId, decoded.booking, {
          actor: 'frontdesk:' + site, idempotencyKey: decoded.idempotencyKey,
        });
        const body = JSON.stringify({
          contract: BOOKING_CONTRACT, site, idempotency_key: decoded.idempotencyKey,
          status: 'ok', booking: { id: booking.id, status: booking.status, version: booking.version },
        });
        return { status: 200, headers: signedHeaders(secret, decoded.nonce, body, Math.floor(clock() / 1000), BOOKING_CONTRACT), body };
      });
      // Never notify an external bridge about a rolled-back booking. The existing
      // bridge is best-effort and only called for a new booking, never a replay.
      for (const args of afterCommit) {
        try { bridgeEvent(...args); } catch { /* committed booking remains authoritative */ }
      }
      return answer;
    } catch (error) {
      if (error instanceof BookingTransportError) return json(error.status, error.code);
      if (error instanceof ChatbotError && [404, 409, 422].includes(error.status))
        return json(error.status, error.status === 409 ? 'conflict' : 'booking_refused');
      return json(503, 'unavailable');
    }
  };
}

/** Same mounted route in production and the disposable PostgreSQL HTTP test. */
export function registerSignedFrontDeskBookingRoute(app: Pick<Express, 'post'>, deps: Dependencies & { rateLimiter: RequestHandler }): void {
  const handle = createSignedFrontDeskBooking(deps);
  app.post(TZFD_BOOKING_PATH, deps.rateLimiter, async (req, res) => {
    const raw = (req as typeof req & { rawBody?: unknown }).rawBody;
    const answer = await handle(raw, req.headers as Record<string, unknown>);
    for (const [name, value] of Object.entries(answer.headers)) res.setHeader(name, value);
    res.status(answer.status).send(answer.body);
  });
}
