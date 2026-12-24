/** Quote reads and status changes shared by the desk routes and API v1 (#1407). Every call needs a pinned
 * withTenant transaction and an upstream owner/admin check. */
import { z } from 'zod';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { quoteProjection } from './quote-create-store.mjs';
import { lockQuoteForTransition } from './booking-quote-store.mjs';
import { planQuoteTransition } from './quote-lifecycle.mjs';
import { unchangedBusinessRow } from './business-mutation-result.mjs';

type Client = Pick<TenantQueryClient, 'query'>;
export const QUOTE_COLUMNS = quoteProjection + ',booking_id AS "bookingId",booking_version AS "bookingVersion",booking_starts_at AS "bookingStartsAt",booking_ends_at AS "bookingEndsAt",booking_staff_user_id AS "bookingStaffUserId",booking_visit_id AS "bookingVisitId",to_jsonb(estimates)->>\'supersedes_quote_id\' AS "supersedesQuoteId"';
export const QUOTE_STATUSES = ['sent', 'approved', 'declined', 'expired'] as const;

/** Most recently changed first. */
export async function listQuotes(db: Client, companyId: string, limit: number, offset: number) {
  return (await db.query(`SELECT ${QUOTE_COLUMNS} FROM estimates WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3`, [companyId, limit, offset])).rows;
}
export async function readQuote(db: Client, companyId: string, quoteId: string) {
  return (await db.query(`SELECT ${QUOTE_COLUMNS} FROM estimates WHERE company_id=$1 AND id=$2`, [companyId, quoteId])).rows[0] ?? null;
}
/** Locks the quote (and its booking), applies the lifecycle plan, and marks a no-op as unchanged. */
export async function transitionQuote(db: Client, companyId: string, quoteId: string, status: (typeof QUOTE_STATUSES)[number]) {
  const q = await lockQuoteForTransition(db, companyId, quoteId, status);
  if (!q) return null;
  const plan = planQuoteTransition(companyId, q, status, q.transactionTime);
  if (!plan) { const { transactionTime: _ignored, ...row } = q; return unchangedBusinessRow(row); }
  // 0047 owns sent_at; do not round-trip PostgreSQL microseconds through JS Date.
  return (await db.query(`UPDATE estimates SET status=$3,updated_at=now() WHERE company_id=$1 AND id=$2 RETURNING ${QUOTE_COLUMNS}`, [companyId, quoteId, plan.status])).rows[0] ?? null;
}

const at = z.union([z.string(), z.date()]).nullable();
export const quoteRecord = z.object({
  id: z.string().uuid(), companyId: z.string().uuid(), clientId: z.string().uuid(), propertyId: z.string().uuid().nullable(),
  workOrderId: z.string().uuid().nullable(), status: z.string(), currency: z.string(),
  subtotalCents: z.number().int(), taxCents: z.number().int(), totalCents: z.number().int(),
  sentAt: at, expiresAt: at, notes: z.string().nullable(),
  serviceId: z.string().uuid().nullable(), serviceVersion: z.number().int().nullable(), serviceName: z.string().nullable(),
  pricingMode: z.string().nullable(), rateCents: z.number().int().nullable(), durationMinutes: z.number().int().nullable(), taxRateBps: z.number().int().nullable(),
  multilineSnapshot: z.unknown().nullable(),
  bookingId: z.string().nullable(), bookingVersion: z.number().int().nullable(), bookingStartsAt: at, bookingEndsAt: at,
  bookingStaffUserId: z.string().nullable(), bookingVisitId: z.string().nullable(), supersedesQuoteId: z.string().nullable(),
}).strict();
