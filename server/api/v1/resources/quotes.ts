/** /api/v1/quotes (#1407). Owner or admin. Creating a quote needs a paid plan; reading and changing
 * status don't. Audit actions match the desk routes. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { unchangedBusinessRow } from '../../../modules/business/business-mutation-result.mjs';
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
const job = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), clientId: z.string().uuid(), propertyId: z.string().uuid().nullable(), title: z.string(), status: z.string(), visitId: z.string().uuid().optional() });
const reissuePreview = z.object({}).passthrough();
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
      return result?.quote ? unchangedIf(result.quote, result.created === false) : null;
    },
  },
  {
    method: 'patch', path: '/quotes/:quoteId/status', operationId: 'changeQuoteStatus', tag: 'Quotes', summary: 'Mark a quote sent, approved, declined or expired',
    params: quoteId, body: z.object({ status: z.enum(QUOTE_STATUSES) }).strict(), response: quoteRecord,
    audit: { action: 'business.quote.transition' },
    run: (db, co, input) => transitionQuote(db, co, id(input.params.quoteId), input.body.status as (typeof QUOTE_STATUSES)[number]),
  },
  {
    method: 'get', path: '/quotes/:quoteId/reissue', operationId: 'previewQuoteReissue', tag: 'Quotes', summary: 'Check whether a booking quote needs reissuing after its booking changed',
    params: quoteId, response: reissuePreview,
    run: (db, co, input) => inspectBookingQuoteReissue(db, co, id(input.params.quoteId)),
  },
  {
    method: 'post', path: '/quotes/:quoteId/reissue', operationId: 'reissueQuote', tag: 'Quotes', summary: 'Reissue a booking quote at the booking\'s current version',
    params: quoteId, body: z.object({ expectedVersion: z.number().int().min(1).max(2147483647), confirmed: z.literal(true) }).strict(), response: quoteRecord, paidPlan: true,
    audit: { action: 'business.quote.create' },
    run: async (db, co, input) => {
      const result = await reissueBookingQuote(db, co, id(input.params.quoteId), input.body.expectedVersion as number) as Created<Record<string, unknown>> | null;
      return result?.quote ? unchangedIf(result.quote, result.created === false) : null;
    },
  },
  {
    method: 'post', path: '/quotes/:quoteId/job', operationId: 'createJobFromQuote', tag: 'Quotes', summary: 'Create the job for an approved quote',
    params: quoteId, body: z.object({ title: z.string().trim().min(1).max(200) }).strict(), response: job,
    audit: { action: 'business.job.create' },
    run: async (db, co, input) => {
      const result = await createJobWithBookingVisit(db, co, id(input.params.quoteId), input.body.title as string) as { created?: boolean; id?: string; visitId?: string } | null;
      if (!result?.id) return null;
      const row = (await db.query<Record<string, unknown>>('SELECT id,company_id AS "companyId",client_id AS "clientId",property_id AS "propertyId",title,status FROM work_orders WHERE company_id=$1 AND id=$2', [co, result.id])).rows[0];
      return row ? unchangedIf({ ...row, ...(result.visitId ? { visitId: result.visitId } : {}) }, result.created === false) : null;
    },
  },
]);
