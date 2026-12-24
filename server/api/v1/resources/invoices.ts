/** /api/v1/invoices and /api/v1/payments (#1407 item 5, #684). Owner or admin; reversing a receipt is owner only.
 * Thin adapters over the canonical invoice stores: the same lifecycle checks, database triggers and audit
 * actions as the desk routes. Recording a receipt confirms money the team received; it never charges,
 * refunds or moves money. Creating an invoice needs a paid plan and arrives with the kernel's plan check. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { changeServiceInvoice, recordServicePayment, listServiceInvoiceReceipts } from '../../../modules/business/service-invoice-store.mjs';
import { reverseServicePayment } from '../../../modules/business/service-invoice-reversal-store.mjs';
import { readServiceInvoicePaymentInstructions } from '../../../modules/business/service-payment-method-store.mjs';
import {
  INVOICE_ACTIONS, INVOICE_STATUSES, companyReceiptRecord, invoiceRecord, listCompanyReceipts, listServiceInvoices,
  paymentInstructionsRecord, paymentResultRecord, readServiceInvoice, receiptHistoryRecord, reversalResultRecord,
} from '../../../modules/business/invoice-read.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

const invoiceId = z.object({ invoiceId: uuid }).strict();
const invoicePaymentId = z.object({ invoiceId: uuid, paymentId: uuid }).strict();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
// The Idempotency-Key header is the receipt's key, so an exact retry returns the first receipt.
const receiptBody = z.object({
  amountCents: z.number().int().min(1).max(2147483647), currency: z.string().regex(/^[A-Z]{3}$/),
  method: z.enum(['cash', 'payid', 'bank_transfer', 'card', 'other']), receivedOn: dateOnly,
  reference: z.string().trim().min(1).max(128), evidenceNote: z.string().trim().min(1).max(1000), confirmedReceived: z.literal(true),
}).strict();
const reversalBody = z.object({ reason: z.string().trim().min(1).max(1000), confirmedReversal: z.literal(true) }).strict();
const str = (v: unknown) => v as string;
const KEY_REUSED = 'This Idempotency-Key was already used for a different request. Send a new key.';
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

export const invoiceRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/invoices', operationId: 'listInvoices', tag: 'Invoices', summary: 'List service invoices, most recently changed first',
    query: listQuery.extend({ status: z.enum(INVOICE_STATUSES).optional() }).strict(), response: invoiceRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      return pageOf(await listServiceInvoices(db, co, limit, offset, (input.query.status as string | undefined) ?? null), limit, offset);
    },
  },
  {
    method: 'get', path: '/invoices/:invoiceId', operationId: 'getInvoice', tag: 'Invoices', summary: 'Read one service invoice',
    params: invoiceId, response: invoiceRecord,
    run: (db, co, input) => readServiceInvoice(db, co, str(input.params.invoiceId)),
  },
  {
    method: 'patch', path: '/invoices/:invoiceId/status', operationId: 'changeInvoiceStatus', tag: 'Invoices', summary: 'Issue, mark overdue or void an invoice',
    params: invoiceId, body: z.object({ action: z.enum(INVOICE_ACTIONS) }).strict(), response: invoiceRecord,
    audit: { action: 'business.invoice.transition' },
    run: (db, co, input) => changeServiceInvoice(db, co, str(input.params.invoiceId), str(input.body.action)),
  },
  {
    method: 'get', path: '/invoices/:invoiceId/payment-instructions', operationId: 'getInvoicePaymentInstructions', tag: 'Invoices', summary: 'Payment instructions captured when the invoice was issued',
    params: invoiceId, response: paymentInstructionsRecord,
    run: (db, co, input) => readServiceInvoicePaymentInstructions(db, co, str(input.params.invoiceId)),
  },
  {
    method: 'get', path: '/invoices/:invoiceId/payments', operationId: 'listInvoiceReceipts', tag: 'Payments', summary: 'Complete recorded receipt history for one invoice, with reversals',
    params: invoiceId, response: receiptHistoryRecord,
    run: (db, co, input) => listServiceInvoiceReceipts(db, co, str(input.params.invoiceId)),
  },
  {
    method: 'post', path: '/invoices/:invoiceId/payments', operationId: 'recordInvoiceReceipt', tag: 'Payments', summary: 'Record money the team received against an invoice',
    params: invoiceId, body: receiptBody, idempotent: true, response: paymentResultRecord,
    audit: { action: 'business.payment.record', resource: data => str(data.paymentId), shouldAudit: created },
    run: (db, co, input, actor) => keyed(() => recordServicePayment(db, co, str(input.params.invoiceId), { ...input.body, idempotencyKey: input.idempotencyKey }, actor)),
  },
  {
    method: 'post', path: '/invoices/:invoiceId/payments/:paymentId/reversal', operationId: 'reverseInvoiceReceipt', tag: 'Payments', summary: 'Reverse one whole receipt recorded in error (owner only; nothing is refunded)',
    params: invoicePaymentId, body: reversalBody, idempotent: true, requiredRole: 'owner', response: reversalResultRecord,
    audit: { action: 'business.payment.reverse', resource: data => str(data.reversalId), shouldAudit: created },
    run: (db, co, input, actor) => keyed(() => reverseServicePayment(db, co, str(input.params.invoiceId), str(input.params.paymentId),
      { ...input.body, idempotencyKey: input.idempotencyKey }, actor)),
  },
  {
    method: 'get', path: '/payments', operationId: 'listPayments', tag: 'Payments', summary: 'Recorded receipts across the business, newest first',
    query: listQuery, response: companyReceiptRecord, list: true,
    run: async (db, co, input) => { const { limit, offset } = readPage(input.query); return pageOf(await listCompanyReceipts(db, co, limit, offset), limit, offset); },
  },
]);
