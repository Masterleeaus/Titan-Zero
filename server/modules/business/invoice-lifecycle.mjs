// Original Supercharged service-invoice rules, guided by Sorted #644 / #629.
// Not the platform billing invoice model. Call only with current authorized
// rows inside a tenant transaction; persist the plan and ledger atomically.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = v => typeof v === 'string' && UUID.test(v);
const MAX = 2147483647;
const cents = v => Number.isSafeInteger(v) && v >= 0 && v <= MAX;
const currency = v => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
const payable = new Set(['sent', 'partial', 'overdue']);
const methods = new Set(['cash', 'payid', 'bank_transfer', 'card', 'other']);
function validDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function evidenceText(value, max) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !Array.prototype.some.call(value, (_, index) => { const code = value.charCodeAt(index); return code <= 31 || code === 127; });
}
function instant(v) {
  if (!(v instanceof Date) || !Number.isFinite(v.getTime())) throw Error('Invalid timestamp');
  return v.getTime();
}
function totals(row) {
  if (!row || ![row.subtotalCents, row.taxCents, row.totalCents].every(cents) ||
      row.subtotalCents + row.taxCents !== row.totalCents || !currency(row.currency)) throw Error('Invalid invoice totals or currency');
}
export function invoiceRecord(companyId, invoice) {
  if (!id(companyId) || !invoice || invoice.companyId !== companyId || !id(invoice.id)) throw Error('Invoice unavailable');
  totals(invoice);
  const { status, paidCents: paid, totalCents: total } = invoice;
  if (!cents(paid) || paid > total) throw Error('Invalid paid balance');
  const valid = (['draft', 'void'].includes(status) && paid === 0) ||
    (status === 'sent' && paid === 0 && total > 0) ||
    (status === 'partial' && paid > 0 && paid < total) ||
    (status === 'overdue' && paid < total) ||
    (status === 'paid' && paid === total);
  if (!valid) throw Error('Invalid invoice state');
}
export function assertInvoiceEditable(companyId, invoice) {
  invoiceRecord(companyId, invoice);
  if (invoice.status !== 'draft') throw Error('Issued invoice is immutable');
}
export function planInvoiceAction(companyId, invoice, action, now) {
  invoiceRecord(companyId, invoice);
  const at = instant(now);
  if (action === 'issue') {
    if (invoice.status !== 'draft') throw Error('Only draft invoices can be issued');
    if (invoice.dueAt != null && instant(invoice.dueAt) < at) throw Error('Due date precedes issue date');
    // A zero-value invoice is settled without creating a payment entry.
    return Object.freeze({ status: invoice.totalCents === 0 ? 'paid' : 'sent', issuedAt: new Date(at),
      paidAt: invoice.totalCents === 0 ? new Date(at) : null });
  }
  if (action === 'mark_overdue') {
    if (!payable.has(invoice.status) || invoice.dueAt == null || instant(invoice.dueAt) >= at) throw Error('Invoice is not overdue');
    return invoice.status === 'overdue' ? null : Object.freeze({ status: 'overdue' });
  }
  if (action === 'void') {
    if (invoice.status === 'void') return null;
    if (invoice.status === 'paid' || invoice.paidCents !== 0) throw Error('Recorded payments require reconciliation before voiding');
    return Object.freeze({ status: 'void' });
  }
  throw Error('Invalid invoice action');
}

export class PaymentOverBalanceError extends Error {
  constructor() { super('Payment exceeds remaining balance'); }
}

// Exact saved receipt identity was verified; an existing reversal is not a no-write refusal.
export class PaymentAlreadyReversed extends Error { constructor() { super('Receipt was recorded then reversed'); } }

// This error is reserved for the locked invoice writer AFTER planPayment has
// established that no matching receipt already exists. Never construct it from
// database error text, an uncertain transport result, or an idempotency conflict.
export class PaymentHistoryRefusal extends Error {
  constructor(reason) {
    if(reason!=='unverified'&&reason!=='limit')throw TypeError('Invalid receipt refusal reason');
    super(reason==='limit'?'Receipt history verification limit reached':'Receipt ledger requires reconciliation');
    this.reason=reason;
  }
}

// existingPayment must be the result of a ledger lookup for this invoice and
// key in the same locked transaction, or null when absent. Enforce a unique
// (company_id, invoice_id, idempotency_key) constraint in persistence.
// This records a payment received; it never initiates or confirms a transfer.
export function planPayment(companyId, invoice, payment, existingPayment, now) {
  invoiceRecord(companyId, invoice);
  const at = instant(now);
  if (!payment || !cents(payment.amountCents) || payment.amountCents === 0 || payment.currency !== invoice.currency ||
      !methods.has(payment.method) || typeof payment.idempotencyKey !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(payment.idempotencyKey) || !validDateOnly(payment.receivedOn) ||
      !evidenceText(payment.reference, 128) || !evidenceText(payment.evidenceNote, 1000) ||
      payment.confirmedReceived !== true) throw TypeError('Invalid payment');
  if (typeof payment.recordedBy !== 'string' || !payment.recordedBy.trim() || payment.recordedBy.length > 255 || payment.recordedBy.trim() !== payment.recordedBy)
    throw TypeError('Invalid payment actor');
  const ledger = { companyId, invoiceId: invoice.id, amountCents: payment.amountCents,
    currency: payment.currency, method: payment.method, idempotencyKey: payment.idempotencyKey,
    receivedOn: payment.receivedOn, reference: payment.reference, evidenceNote: payment.evidenceNote, recordedBy: payment.recordedBy };
  if (existingPayment !== null) {
    if (!existingPayment || !id(existingPayment.id) || Object.entries(ledger).some(([k, v]) => existingPayment[k] !== v)) throw Error('Payment idempotency conflict');
    if (existingPayment.reversed === true) throw new PaymentAlreadyReversed();
    // An exact key proves identity, not that the locked invoice reflects the receipt.
    // Never acknowledge a replay against inconsistent canonical paid evidence.
    if (invoice.paidCents < existingPayment.amountCents) throw Error('Receipt balance mismatch');
    return Object.freeze({ action: 'existing', paymentId: existingPayment.id });
  }
  if (invoice.status === 'paid') throw new PaymentOverBalanceError();
  if (!payable.has(invoice.status)) throw Error('Invoice is not payable');
  if (payment.amountCents > invoice.totalCents - invoice.paidCents) throw new PaymentOverBalanceError();
  const paidCents = invoice.paidCents + payment.amountCents;
  const settled = paidCents === invoice.totalCents;
  const late = invoice.dueAt != null && instant(invoice.dueAt) < at;
  return Object.freeze({ action: 'record', payment: Object.freeze({ ...ledger, recordedAt: new Date(at) }),
    invoice: Object.freeze({ paidCents, status: settled ? 'paid' : late || invoice.status === 'overdue' ? 'overdue' : 'partial', paidAt: settled ? new Date(at) : null }) });
}
