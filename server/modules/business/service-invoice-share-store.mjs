// Customer view links for issued service invoices (#1115, #684).
// Owner/admin calls run inside the authorized business transaction. The public read runs
// inside withTenant for the company named in the link, so RLS bounds it. Only the SHA-256 of
// a link secret is stored; the secret is returned once, when the link is made.
// Read only for customers: no payment, receipt, message or provider is touched here.
import { createHash, randomBytes } from 'node:crypto';
import { invoiceRecord } from './invoice-lifecycle.mjs';
import { readServiceInvoicePaymentInstructions } from './service-payment-method-store.mjs';
import { BusinessHttpError } from './business-http.mjs';
import { unchangedBusinessRow } from './business-mutation-result.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
// Owner decision (Jason, 23 December 2026): customer links last 30 days.
export const SHARE_LINK_DAYS = 30;
function ids(...values) { if (values.some(v => typeof v !== 'string' || !UUID.test(v))) throw TypeError('Invalid record identity'); }
function actor(value) { if (typeof value !== 'string' || !value || value.length > 255) throw TypeError('Invalid actor'); }
const validDate = d => d instanceof Date && Number.isFinite(d.getTime());

export function newShareToken() { return randomBytes(32).toString('base64url'); }
export function isShareToken(token) { return typeof token === 'string' && TOKEN.test(token); }
export function hashShareToken(token) {
  if (!isShareToken(token)) throw TypeError('Invalid share token');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const linkColumns = 'id,invoice_id AS "invoiceId",created_at AS "createdAt",expires_at AS "expiresAt"';
function linkSummary(row, invoiceId) {
  if (!row || !UUID.test(row.id) || row.invoiceId !== invoiceId || !validDate(row.createdAt) || !validDate(row.expiresAt) || row.expiresAt <= row.createdAt)
    throw Error('Invalid share link');
  return { id: row.id, invoiceId, createdAt: row.createdAt, expiresAt: row.expiresAt };
}
async function lockInvoice(client, companyId, invoiceId) {
  return (await client.query('SELECT id,status FROM public.service_invoices WHERE company_id=$1 AND id=$2 FOR UPDATE', [companyId, invoiceId])).rows[0] ?? null;
}

/** Make the invoice's one customer link, revoking any earlier open link. Returns the secret once. */
export async function createServiceInvoiceShareLink(client, companyId, invoiceId, actorId, token = newShareToken()) {
  ids(companyId, invoiceId); actor(actorId);
  const hash = hashShareToken(token);
  const invoice = await lockInvoice(client, companyId, invoiceId);
  if (!invoice) return null;
  if (invoice.status === 'draft') throw new BusinessHttpError(409, 'Issue the invoice before sharing it with the customer.');
  const replaced = (await client.query(`UPDATE public.service_invoice_share_links SET revoked_at=now(),revoked_by=$3
    WHERE company_id=$1 AND invoice_id=$2 AND revoked_at IS NULL RETURNING id`, [companyId, invoiceId, actorId])).rows.length;
  const row = (await client.query(`INSERT INTO public.service_invoice_share_links(company_id,invoice_id,token_hash,created_by,expires_at)
    VALUES($1,$2,$3,$4,now()+make_interval(days=>$5)) RETURNING ${linkColumns}`, [companyId, invoiceId, hash, actorId, SHARE_LINK_DAYS])).rows[0];
  return Object.freeze({ ...linkSummary(row, invoiceId), token, replacedLinks: replaced });
}

/** Revoke the invoice's open customer link. A missing open link is a no-op, not an error. */
export async function revokeServiceInvoiceShareLink(client, companyId, invoiceId, actorId) {
  ids(companyId, invoiceId); actor(actorId);
  const invoice = await lockInvoice(client, companyId, invoiceId);
  if (!invoice) return null;
  const row = (await client.query(`UPDATE public.service_invoice_share_links SET revoked_at=now(),revoked_by=$3
    WHERE company_id=$1 AND invoice_id=$2 AND revoked_at IS NULL RETURNING ${linkColumns}`, [companyId, invoiceId, actorId])).rows[0];
  return row ? Object.freeze({ revoked: true, ...linkSummary(row, invoiceId) }) : unchangedBusinessRow({ revoked: false, invoiceId });
}

/** Owner/admin status of the open link, without the secret (only its hash is stored). */
export async function readServiceInvoiceShareLink(client, companyId, invoiceId) {
  ids(companyId, invoiceId);
  const rows = (await client.query(`SELECT i.id AS "invoice",l.id,l.invoice_id AS "invoiceId",l.created_at AS "createdAt",l.expires_at AS "expiresAt",
     l.expires_at<=now() AS expired
    FROM public.service_invoices i
    LEFT JOIN public.service_invoice_share_links l ON l.company_id=i.company_id AND l.invoice_id=i.id AND l.revoked_at IS NULL
    WHERE i.company_id=$1 AND i.id=$2`, [companyId, invoiceId])).rows;
  if (rows.length === 0) return null;
  if (rows.length > 1) throw Error('Invalid share link');
  const row = rows[0];
  if (row.id === null) return Object.freeze({ invoiceId, link: null });
  return Object.freeze({ invoiceId, link: Object.freeze({ ...linkSummary(row, invoiceId), expired: row.expired === true }) });
}

/**
 * The customer's read-only view for a valid, open, unexpired link. Returns null for any
 * other link, a draft invoice or invalid evidence, so the public route answers one way.
 * Never returns the customer's name, receipts, notes, staff or settings.
 */
export async function readSharedServiceInvoice(client, companyId, token) {
  ids(companyId);
  const hash = hashShareToken(token);
  const link = (await client.query(`SELECT invoice_id AS "invoiceId",expires_at AS "expiresAt" FROM public.service_invoice_share_links
    WHERE company_id=$1 AND token_hash=$2 AND revoked_at IS NULL AND expires_at>now()`, [companyId, hash])).rows[0];
  if (!link || !UUID.test(link.invoiceId) || !validDate(link.expiresAt)) return null;
  const invoice = (await client.query(`SELECT i.id,i.company_id AS "companyId",i.status,i.currency,i.subtotal_cents AS "subtotalCents",
     i.tax_cents AS "taxCents",i.total_cents AS "totalCents",i.paid_cents AS "paidCents",i.due_at AS "dueAt",i.issued_at AS "issuedAt",
     i.paid_at AS "paidAt",c.name AS "businessName"
    FROM public.service_invoices i JOIN public.companies c ON c.id=i.company_id
    WHERE i.company_id=$1 AND i.id=$2`, [companyId, link.invoiceId])).rows[0];
  if (!invoice || invoice.companyId !== companyId || invoice.id !== link.invoiceId || invoice.status === 'draft') return null;
  try { invoiceRecord(companyId, invoice); } catch { return null; }
  if (!validDate(invoice.issuedAt) || typeof invoice.businessName !== 'string' || !invoice.businessName.trim()) return null;
  const instructions = await readServiceInvoicePaymentInstructions(client, companyId, invoice.id);
  if (!instructions || instructions.invoiceId !== invoice.id) return null;
  // Under READ COMMITTED a payment/void may commit between the two reads.
  // Refuse a contradictory view rather than exposing stale instructions.
  if (invoice.status === 'paid' ? instructions.evidence !== 'paid' :
      invoice.status === 'void' ? instructions.evidence !== 'not_payable' :
      !['configured','not_configured'].includes(instructions.evidence)) return null;
  return Object.freeze({
    contract: 'customer-invoice-view.v1',
    businessName: invoice.businessName.trim(),
    reference: invoice.id,
    status: invoice.status,
    currency: invoice.currency,
    subtotalCents: invoice.subtotalCents,
    taxCents: invoice.taxCents,
    totalCents: invoice.totalCents,
    paidCents: invoice.paidCents,
    balanceCents: invoice.status === 'void' ? 0 : invoice.totalCents - invoice.paidCents,
    dueAt: invoice.dueAt ?? null,
    issuedAt: invoice.issuedAt,
    paidAt: invoice.paidAt ?? null,
    linkExpiresAt: link.expiresAt,
    payment: Object.freeze({
      evidence: instructions.evidence,
      methods: Object.freeze(instructions.methods.map(m => Object.freeze({
        method: m.method, recipientName: m.recipientName, payidValue: m.payidValue,
        bankBsb: m.bankBsb, bankAccountNumber: m.bankAccountNumber, paymentTerms: m.paymentTerms,
      }))),
    }),
  });
}
