/** /api/v1/invoices and /api/v1/payments (#1407 item 5, #684). Owner or admin; reversing a receipt is owner only.
 * Thin adapters over the canonical invoice stores: the same lifecycle checks, database triggers and audit
 * actions as the desk routes. Recording a receipt confirms money the team received; it never charges,
 * refunds or moves money. Creating an invoice needs a current paid plan (Assistant or Agent Teams). */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { createServiceInvoice, changeServiceInvoice, recordServicePayment, listServiceInvoiceReceipts } from '../../../modules/business/service-invoice-store.mjs';
import { reverseServicePayment } from '../../../modules/business/service-invoice-reversal-store.mjs';
import { readServiceInvoicePaymentInstructions } from '../../../modules/business/service-payment-method-store.mjs';
import {
  INVOICE_ACTIONS, INVOICE_STATUSES, companyReceiptRecord, invoiceRecord, listCompanyReceipts, listServiceInvoices,
  paymentInstructionsRecord, paymentResultRecord, readServiceInvoice, receiptHistoryRecord, reversalResultRecord, verifiedWire,
} from '../../../modules/business/invoice-read.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

// PostgreSQL renders UUIDs in lowercase. Normalize validated path identities before
// canonical stores compare them to locked database evidence; case is not identity.
const canonicalUuid = uuid.transform(value => value.toLowerCase());
const invoiceId = z.object({ invoiceId: canonicalUuid }).strict();
const invoicePaymentId = z.object({ invoiceId: canonicalUuid, paymentId: canonicalUuid }).strict();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
// The key is scoped to this company and invoice. Exact replay identifies the receipt; a reversed receipt returns the canonical outcome marker.
const receiptBody = z.object({
  amountCents: z.number().int().min(1).max(2147483647), currency: z.string().regex(/^[A-Z]{3}$/),
  method: z.enum(['cash', 'payid', 'bank_transfer', 'card', 'other']), receivedOn: dateOnly,
  reference: z.string().trim().min(1).max(128), evidenceNote: z.string().trim().min(1).max(1000), confirmedReceived: z.literal(true),
}).strict();
const reversalBody = z.object({ reason: z.string().trim().min(1).max(1000), confirmedReversal: z.literal(true) }).strict();
const str = (v: unknown) => v as string;
const KEY_REUSED = 'This Idempotency-Key was already used for a different request. Reconcile the original receipt or reversal before recording anything new.';
/** A reused key with a different body answers 409 IDEMPOTENCY_KEY_REUSED, as for every v1 create. */
async function keyed<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    const e = error as { message?: string; code?: string };
    if (e?.message === 'Payment idempotency conflict' || e?.code === 'REVERSAL_KEY_CONFLICT') throw new BusinessHttpError(409, KEY_REUSED, 'IDEMPOTENCY_KEY_REUSED');
    throw error;
  }
}
const created = (data: Record<string, unknown>) => data.created !== false;
// One invoice per quote: the quote is the invoice's identity. A repeat recovers the existing invoice as it
// stands (created: false), whatever due date the repeat asks for; nothing changes and nothing is audited.
const createInvoice = z.object({ quoteId: canonicalUuid, dueAt: z.string().datetime({ offset: true }).nullable().optional() }).strict();
const createInvoiceResult = z.object({ created: z.boolean(), invoice: invoiceRecord }).strict();
const NOT_INVOICEABLE = new Set(['Approved quote and linked job required', 'Completed matching job required']);

export const invoiceRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'post', path: '/invoices', operationId: 'createInvoice', tag: 'Invoices', summary: 'Create the draft invoice for an approved quote whose job is completed (paid plan)',
    body: createInvoice, paidPlan: true, response: createInvoiceResult,
    audit: { action: 'business.invoice.create', resource: data => str((data.invoice as Record<string, unknown>).id), shouldAudit: created },
    run: async (db, co, input) => {
      const dueAt = typeof input.body.dueAt === 'string' ? new Date(input.body.dueAt) : null;
      let result: { created?: boolean; invoice?: Record<string, unknown> } | null;
      try { result = await createServiceInvoice(db, co, str(input.body.quoteId), dueAt); }
      catch (error) {
        if (NOT_INVOICEABLE.has((error as Error)?.message)) throw new BusinessHttpError(409, 'Invoice an approved quote once its job is completed.', 'QUOTE_NOT_INVOICEABLE');
        throw error;
      }
      // null: the quote isn't in this business.
      if (!result?.invoice) return null;
      // The due date is checked only for a new invoice, so a late exact retry still recovers the existing one.
      // Throwing here unwinds the transaction, so the new row is never kept.
      if (result.created !== false && dueAt && dueAt.getTime() <= Date.now()) throw new BusinessHttpError(400, 'Choose a due date in the future.', 'INVALID_REQUEST');
      return verifiedWire(createInvoiceResult, { created: result.created !== false, invoice: result.invoice });
    },
  },
  {
    method: 'get', path: '/invoices', operationId: 'listInvoices', tag: 'Invoices', summary: 'List service invoices, most recently changed first',
    query: listQuery.extend({ status: z.enum(INVOICE_STATUSES).optional() }).strict(), response: invoiceRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      return pageOf(verifiedWire(z.array(invoiceRecord), await listServiceInvoices(db, co, limit, offset, (input.query.status as string | undefined) ?? null)), limit, offset);
    },
  },
  {
    method: 'get', path: '/invoices/:invoiceId', operationId: 'getInvoice', tag: 'Invoices', summary: 'Read one service invoice',
    params: invoiceId, response: invoiceRecord,
    run: async (db, co, input) => verifiedWire(invoiceRecord, await readServiceInvoice(db, co, str(input.params.invoiceId))),
  },
  {
    method: 'patch', path: '/invoices/:invoiceId/status', operationId: 'changeInvoiceStatus', tag: 'Invoices', summary: 'Issue, mark overdue or void an invoice',
    params: invoiceId, body: z.object({ action: z.enum(INVOICE_ACTIONS) }).strict(), response: invoiceRecord,
    audit: { action: 'business.invoice.transition' },
    run: async (db, co, input) => verifiedWire(invoiceRecord, await changeServiceInvoice(db, co, str(input.params.invoiceId), str(input.body.action))),
  },
  {
    method: 'get', path: '/invoices/:invoiceId/payment-instructions', operationId: 'getInvoicePaymentInstructions', tag: 'Invoices', summary: 'Payment instructions captured when the invoice was issued',
    params: invoiceId, response: paymentInstructionsRecord,
    run: async (db, co, input) => verifiedWire(paymentInstructionsRecord, await readServiceInvoicePaymentInstructions(db, co, str(input.params.invoiceId))),
  },
  {
    method: 'get', path: '/invoices/:invoiceId/payments', operationId: 'listInvoiceReceipts', tag: 'Payments', summary: 'Complete recorded receipt history for one invoice, with reversals',
    params: invoiceId, response: receiptHistoryRecord,
    run: async (db, co, input) => verifiedWire(receiptHistoryRecord, await listServiceInvoiceReceipts(db, co, str(input.params.invoiceId))),
  },
  {
    method: 'post', path: '/invoices/:invoiceId/payments', operationId: 'recordInvoiceReceipt', tag: 'Payments', summary: 'Record money the team received against an invoice',
    params: invoiceId, body: receiptBody, idempotent: true, response: paymentResultRecord,
    audit: { action: 'business.payment.record', resource: data => str(data.paymentId), shouldAudit: created },
    run: (db, co, input, actor) => keyed(async () => verifiedWire(paymentResultRecord, await recordServicePayment(db, co, str(input.params.invoiceId), { ...input.body, idempotencyKey: input.idempotencyKey }, actor))),
  },
  {
    method: 'post', path: '/invoices/:invoiceId/payments/:paymentId/reversal', operationId: 'reverseInvoiceReceipt', tag: 'Payments', summary: 'Reverse one whole receipt recorded in error (owner only; nothing is refunded)',
    params: invoicePaymentId, body: reversalBody, idempotent: true, requiredRole: 'owner', response: reversalResultRecord,
    audit: { action: 'business.payment.reverse', resource: data => str(data.reversalId), shouldAudit: created },
    run: (db, co, input, actor) => keyed(async () => verifiedWire(reversalResultRecord, await reverseServicePayment(db, co, str(input.params.invoiceId), str(input.params.paymentId),
      { ...input.body, idempotencyKey: input.idempotencyKey }, actor))),
  },
  {
    method: 'get', path: '/payments', operationId: 'listPayments', tag: 'Payments', summary: 'Raw company receipt audit index, not verified balance or settlement',
    query: listQuery, response: companyReceiptRecord, list: true,
    run: async (db, co, input) => { const { limit, offset } = readPage(input.query); return pageOf(verifiedWire(z.array(companyReceiptRecord), await listCompanyReceipts(db, co, limit, offset)), limit, offset); },
  },
]);
