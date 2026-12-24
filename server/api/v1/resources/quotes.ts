/** /api/v1/quotes (#1407). Owner or admin. Creating a quote needs a paid plan; reading and changing
 * status don't. Audit actions match the desk routes. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { isUnchangedBusinessRow, unchangedBusinessRow } from '../../../modules/business/business-mutation-result.mjs';
import { createCatalogueQuote } from '../../../modules/business/quote-create-store.mjs';
import { createJobWithBookingVisit, inspectBookingQuoteReissue, reissueBookingQuote } from '../../../modules/business/booking-quote-store.mjs';
import { listQuotes, QUOTE_STATUSES, quoteRecord, readQuote, transitionQuote } from '../../../modules/business/quote-read.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

const quoteId = z.object({ quoteId: uuid }).strict();
const when = z.string().datetime({ offset: true }).transform(s => new Date(s));
const createQuote = z.object({
  clientId: uuid, propertyId: uuid.nullable().optional(), serviceId: uuid,
  durationMinutes: z.number().int().min(5).max(480), taxRateBps: z.number().int().min(0).max(10000),
  notes: z.string().max(4000).nullable().optional(), expiresAt: when.nullable().optional(),
}).strict();
export const quoteJobRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), clientId: z.string().uuid(), propertyId: z.string().uuid().nullable(), title: z.string(), status: z.string(), visitId: z.string().uuid().optional() }).strict();
const at = z.union([z.string(), z.date()]);
/** Whether a booking quote can be reissued at its booking's current version, and what that version is. */
export const reissuePreviewRecord = z.object({
  quoteId: z.string().uuid(), companyId: z.string().uuid(), bookingId: z.string(), bookingVersion: z.number().int(), bookingStatus: z.string(),
  startsAt: at, endsAt: at, priceCents: z.number().int().nullable(), currency: z.string().nullable(), latestQuoteId: z.string().uuid(), eligible: z.boolean(),
}).strict();
/** A retry stands for the first answer only while the record is still as that request left it; afterwards the
 * caller is told to read the record instead of getting today's state presented as the original receipt. */
const unchangedQuote = (quote: Record<string, unknown>) => quote.status === 'draft' && quote.sentAt == null && quote.workOrderId == null;
/** Every quote answer is the full declared record (QUOTE_COLUMNS), whichever store wrote it. */
async function quoteAnswer(db: Parameters<typeof readQuote>[0], companyId: string, quoteId: unknown, replay: boolean) {
  const row = await readQuote(db, companyId, id(quoteId)) as Record<string, unknown> | null;
  return row ? unchangedIf(row, replay) : null;
}
const id = (v: unknown) => v as string;
type Created<T> = { created?: boolean; quote?: T } & Record<string, unknown>;
const unchangedIf = <T extends object>(row: T, replay: boolean) => (replay ? unchangedBusinessRow(row) : row);

export const quoteRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/quotes', operationId: 'listQuotes', tag: 'Quotes', summary: 'List quotes, most recently changed first',
    query: listQuery, response: quoteRecord, list: true,
    run: async (db, co, input) => { const { limit, offset } = readPage(input.query); return pageOf(await listQuotes(db, co, limit, offset), limit, offset); },
  },
  {
    method: 'get', path: '/quotes/:quoteId', operationId: 'getQuote', tag: 'Quotes', summary: 'Read one quote',
    params: quoteId, response: quoteRecord,
    run: (db, co, input) => readQuote(db, co, id(input.params.quoteId)),
  },
  {
    method: 'post', path: '/quotes', operationId: 'createQuote', tag: 'Quotes', summary: 'Quote a catalogue service for a customer (paid plan)',
    body: createQuote, idempotent: true, paidPlan: true, response: quoteRecord,
    audit: { action: 'business.quote.create' },
    run: async (db, co, input) => {
      let result: Created<Record<string, unknown>> | null;
      try { result = await createCatalogueQuote(db, co, { ...input.body, creationKey: id(input.idempotencyKey) }); }
      catch (error) {
        if ((error as Error)?.message === 'Quote creation key conflict') throw new BusinessHttpError(409, 'This Idempotency-Key was already used for a different quote.', 'IDEMPOTENCY_KEY_REUSED');
        throw error;
      }
      // null: the customer, property or active service isn't in this business.
      if (!result?.quote) return null;
      if (result.created === false && !unchangedQuote(result.quote)) throw new BusinessHttpError(409, 'This Idempotency-Key created a quote that has since changed. Read it with GET /quotes/{quoteId}.', 'IDEMPOTENCY_KEY_REUSED');
      return quoteAnswer(db, co, result.quote.id, result.created === false);
    },
  },
  {
    method: 'patch', path: '/quotes/:quoteId/status', operationId: 'changeQuoteStatus', tag: 'Quotes', summary: 'Mark a quote sent, approved, declined or expired',
    params: quoteId, body: z.object({ status: z.enum(QUOTE_STATUSES) }).strict(), response: quoteRecord,
    audit: { action: 'business.quote.transition' },
    run: async (db, co, input) => {
      const row = await transitionQuote(db, co, id(input.params.quoteId), input.body.status as (typeof QUOTE_STATUSES)[number]);
      return row ? quoteAnswer(db, co, row.id, isUnchangedBusinessRow(row)) : null;
    },
  },
  {
    method: 'get', path: '/quotes/:quoteId/reissue', operationId: 'previewQuoteReissue', tag: 'Quotes', summary: 'Check whether a booking quote needs reissuing after its booking changed',
    params: quoteId, response: reissuePreviewRecord,
    run: (db, co, input) => inspectBookingQuoteReissue(db, co, id(input.params.quoteId)),
  },
  {
    method: 'post', path: '/quotes/:quoteId/reissue', operationId: 'reissueQuote', tag: 'Quotes', summary: 'Reissue a booking quote at the booking\'s current version',
    params: quoteId, body: z.object({ expectedVersion: z.number().int().min(1).max(2147483647), confirmed: z.literal(true) }).strict(), response: quoteRecord, paidPlan: true,
    audit: { action: 'business.quote.create' },
    run: async (db, co, input) => {
      const result = await reissueBookingQuote(db, co, id(input.params.quoteId), input.body.expectedVersion as number) as Created<Record<string, unknown>> | null;
      if (!result?.quote) return null;
      if (result.created === false && !unchangedQuote(result.quote)) throw new BusinessHttpError(409, 'This quote was already reissued at that booking version, and the new quote has since changed. Read it with GET /quotes/{quoteId}.', 'QUOTE_ALREADY_REISSUED');
      return quoteAnswer(db, co, result.quote.id, result.created === false);
    },
  },
  {
    method: 'post', path: '/quotes/:quoteId/job', operationId: 'createJobFromQuote', tag: 'Quotes', summary: 'Create the job for an approved quote',
    params: quoteId, body: z.object({ title: z.string().trim().min(1).max(200) }).strict(), response: quoteJobRecord,
    audit: { action: 'business.job.create' },
    run: async (db, co, input) => {
      const result = await createJobWithBookingVisit(db, co, id(input.params.quoteId), input.body.title as string) as { created?: boolean; id?: string; visitId?: string } | null;
      if (!result?.id) return null;
      const row = (await db.query<Record<string, unknown>>('SELECT id,company_id AS "companyId",client_id AS "clientId",property_id AS "propertyId",title,status FROM work_orders WHERE company_id=$1 AND id=$2', [co, result.id])).rows[0];
      if (!row) return null;
      // A repeat with the same title answers the job while it is still the draft that request made.
      if (result.created === false && (row.status !== 'draft' || row.title !== input.body.title)) throw new BusinessHttpError(409, 'This quote already has a job, which has since changed or has another title. Read it with GET /jobs/{jobId}.', 'JOB_ALREADY_CREATED');
      return unchangedIf({ ...row, ...(result.visitId ? { visitId: result.visitId } : {}) }, result.created === false);
    },
  },
]);
