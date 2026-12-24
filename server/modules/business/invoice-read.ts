/** Service invoice and receipt reads shared by API v1 (#1407, #684). Every call needs a pinned withTenant
 * transaction and an upstream owner/admin check. Reads only: no idempotency keys are returned, and a recorded
 * receipt is never a bank or card settlement. */
import { z } from 'zod';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';

type Client = Pick<TenantQueryClient, 'query'>;
export const INVOICE_COLUMNS = 'id,company_id AS "companyId",quote_id AS "quoteId",work_order_id AS "workOrderId",client_id AS "clientId",status,currency,subtotal_cents AS "subtotalCents",tax_cents AS "taxCents",total_cents AS "totalCents",paid_cents AS "paidCents",due_at AS "dueAt",issued_at AS "issuedAt",paid_at AS "paidAt"';
export const INVOICE_STATUSES = ['draft', 'sent', 'partial', 'overdue', 'paid', 'void'] as const;
export const INVOICE_ACTIONS = ['issue', 'mark_overdue', 'void'] as const;

/** Most recently changed first, optionally one status. */
export async function listServiceInvoices(db: Client, companyId: string, limit: number, offset: number, status: string | null = null) {
  return (await db.query(`SELECT ${INVOICE_COLUMNS} FROM service_invoices WHERE company_id=$1 AND ($4::text IS NULL OR status=$4) ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset, status])).rows;
}
export async function readServiceInvoice(db: Client, companyId: string, invoiceId: string) {
  return (await db.query(`SELECT ${INVOICE_COLUMNS} FROM service_invoices WHERE company_id=$1 AND id=$2`, [companyId, invoiceId])).rows[0] ?? null;
}

/** Company-wide recorded receipts, newest first. A reversed receipt stays listed and is marked reversed. */
export async function listCompanyReceipts(db: Client, companyId: string, limit: number, offset: number) {
  return (await db.query(`SELECT p.id,p.company_id AS "companyId",p.invoice_id AS "invoiceId",p.amount_cents AS "amountCents",p.currency,p.method,
      p.recorded_at AS "recordedAt",p.received_on::text AS "receivedOn",p.payment_reference AS reference,p.recorded_by AS "recordedBy",
      (v.id IS NOT NULL) AS reversed,v.reversed_at AS "reversedAt"
    FROM public.service_invoice_payments p
    LEFT JOIN public.service_invoice_payment_reversals v ON v.company_id=p.company_id AND v.invoice_id=p.invoice_id AND v.payment_id=p.id
    WHERE p.company_id=$1 AND p.company_id=nullif(current_setting('app.company_id',true),'')::uuid
    ORDER BY p.recorded_at DESC,p.id DESC LIMIT $2 OFFSET $3`, [companyId, limit, offset])).rows;
}

const at = z.union([z.string(), z.date()]).nullable();
const id = z.string().uuid();
export const invoiceRecord = z.object({
  id, companyId: id, quoteId: id, workOrderId: id, clientId: id, status: z.enum(INVOICE_STATUSES), currency: z.string(),
  subtotalCents: z.number().int(), taxCents: z.number().int(), totalCents: z.number().int(), paidCents: z.number().int(),
  dueAt: at, issuedAt: at, paidAt: at,
});
const method = z.enum(['cash', 'payid', 'bank_transfer', 'card', 'other']);
const reversal = z.object({ id, reason: z.string(), reversedBy: z.string(), reversedAt: at }).nullable();
const receipt = z.object({
  id, amountCents: z.number().int(), currency: z.string(), method, recordedAt: at, receivedOn: z.string(),
  reference: z.string(), evidenceNote: z.string(), recordedBy: z.string(), reversal,
});
/** Unverified history returns no receipts, so nobody relies on a partial ledger. */
export const receiptHistoryRecord = z.object({
  invoiceId: id, companyId: id, currency: z.string(), totalCents: z.number().int(), paidCents: z.number().int(),
  evidence: z.enum(['recorded', 'unverified']), receiptCount: z.number().int().nullable(), receipts: z.array(receipt).nullable(),
});
export const companyReceiptRecord = z.object({
  id, companyId: id, invoiceId: id, amountCents: z.number().int(), currency: z.string(), method, recordedAt: at,
  receivedOn: z.string().nullable(), reference: z.string().nullable(), recordedBy: z.string().nullable(), reversed: z.boolean(), reversedAt: at,
});
export const paymentResultRecord = z.object({ created: z.boolean().optional(), paymentId: id, invoice: invoiceRecord.optional() });
export const reversalResultRecord = z.object({ created: z.boolean(), reversalId: id, paymentId: id, invoice: z.object({}).passthrough() });
export const paymentInstructionsRecord = z.object({
  companyId: id, invoiceId: id, evidence: z.enum(['not_issued', 'not_payable', 'paid', 'configured', 'not_configured']),
  methods: z.array(z.object({
    method: z.enum(['cash', 'payid', 'bank_transfer']), version: z.number().int(), currency: z.string(), recipientName: z.string(),
    payidValue: z.string().nullable(), bankBsb: z.string().nullable(), bankAccountNumber: z.string().nullable(), paymentTerms: z.string(),
  })),
});
