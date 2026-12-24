import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertInvoiceEditable, planInvoiceAction, planPayment, PaymentOverBalanceError, PaymentAlreadyReversed } from '../../server/modules/business/invoice-lifecycle.mjs';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1), B = uuid(2), I = uuid(3), P = uuid(4);
const now = new Date('2026-12-14T07:26:47Z');
const future = new Date('2026-12-15T07:26:47Z');
const past = new Date('2026-12-13T07:26:47Z');
const invoice = (status = 'draft', more = {}) => ({ companyId: A, id: I, status, currency: 'AUD', subtotalCents: 10000, taxCents: 1000, totalCents: 11000, paidCents: 0, dueAt: future, ...more });
const payment = (more = {}) => ({ amountCents: 5000, currency: 'AUD', method: 'payid', idempotencyKey: 'receipt-1',
  receivedOn: '2026-12-14', reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', recordedBy: 'staff-1', confirmedReceived: true, ...more });
const existing = (more = {}) => ({ ...payment(), id: P, companyId: A, invoiceId: I, ...more });
test('draft editing and issue; issued fields are immutable', () => {
  assert.doesNotThrow(() => assertInvoiceEditable(A, invoice()));
  assert.deepEqual(planInvoiceAction(A, invoice(), 'issue', now), { status: 'sent', issuedAt: now, paidAt: null });
  assert.throws(() => assertInvoiceEditable(A, invoice('sent')), /immutable/);
  assert.throws(() => planInvoiceAction(A, invoice('sent'), 'issue', now), /draft/);
  assert.throws(() => planInvoiceAction(A, invoice('draft', { dueAt: past }), 'issue', now), /Due date/);
});
test('zero-value invoices settle without a payment entry', () => {
  assert.deepEqual(planInvoiceAction(A, invoice('draft', { subtotalCents: 0, taxCents: 0, totalCents: 0 }), 'issue', now), { status: 'paid', issuedAt: now, paidAt: now });
});
test('partial payment then final payment update balance and status', () => {
  const first = planPayment(A, invoice('sent'), payment(), null, now);
  assert.deepEqual(first.invoice, { paidCents: 5000, status: 'partial', paidAt: null });
  assert.equal(first.payment.invoiceId, I);
  assert.equal(first.payment.companyId, A);
  assert.equal(first.payment.method, 'payid');
  const last = planPayment(A, invoice('partial', { paidCents: 5000 }), payment({ amountCents: 6000, idempotencyKey: 'receipt-2' }), null, now);
  assert.deepEqual(last.invoice, { paidCents: 11000, status: 'paid', paidAt: now });
});
test('overdue requires elapsed due date and preserves late partial balance', () => {
  assert.throws(() => planInvoiceAction(A, invoice('sent'), 'mark_overdue', now), /not overdue/);
  assert.deepEqual(planInvoiceAction(A, invoice('sent', { dueAt: past }), 'mark_overdue', now), { status: 'overdue' });
  assert.equal(planPayment(A, invoice('overdue', { dueAt: past }), payment(), null, now).invoice.status, 'overdue');
  assert.equal(planPayment(A, invoice('sent', { dueAt: past }), payment(), null, now).invoice.status, 'overdue');
});
test('void requires no recorded money and never reopens settled invoices', () => {
  assert.deepEqual(planInvoiceAction(A, invoice('sent'), 'void', now), { status: 'void' });
  assert.equal(planInvoiceAction(A, invoice('void'), 'void', now), null);
  for (const row of [invoice('partial', { paidCents: 1 }), invoice('paid', { paidCents: 11000 })]) assert.throws(() => planInvoiceAction(A, row, 'void', now), /reconciliation/);
});
test('invalid amounts, overpayment, currencies and nonpayable states are rejected', () => {
  for (const amountCents of [0, -1, 0.5, NaN, 2147483648]) assert.throws(() => planPayment(A, invoice('sent'), payment({ amountCents }), null, now), /Invalid payment/);
  assert.throws(() => planPayment(A, invoice('partial', { paidCents: 10000 }), payment(), null, now), PaymentOverBalanceError);
  for (const more of [{ currency: 'USD' }, { method: 'unknown' }, { idempotencyKey: '' }, { receivedOn: '2026-02-30' },
    { reference: ' ' }, { evidenceNote: ' ' }, { confirmedReceived: false }])
    assert.throws(() => planPayment(A, invoice('sent'), payment(more), null, now), /Invalid payment/);
  for (const row of [invoice(), invoice('void')]) assert.throws(() => planPayment(A, row, payment(), null, now), error => !(error instanceof PaymentOverBalanceError) && /not payable/.test(error.message));
  for (const row of [invoice('paid', { paidCents: 11000 }), invoice('paid', { subtotalCents: 0, taxCents: 0, totalCents: 0 })]) assert.throws(() => planPayment(A, row, payment(), null, now), PaymentOverBalanceError);
});
test('identical replay returns existing receipt even after settlement; changed payload conflicts', () => {
  const row = invoice('paid', { paidCents: 11000 });
  assert.deepEqual(planPayment(A, row, payment(), existing(), now), { action: 'existing', paymentId: P });
  for (const more of [{ amountCents: 4999 }, { method: 'cash' }, { invoiceId: uuid(9) }, { companyId: B }, { idempotencyKey: 'other' }]) assert.throws(() => planPayment(A, row, payment(), existing(more), now), /conflict/);
  assert.throws(() => planPayment(A, invoice('sent'), payment(), undefined, now), /conflict/);
});
test('tenant mismatch, inconsistent totals, corrupted balance or invalid time fail closed', () => {
  assert.throws(() => planPayment(B, invoice('sent'), payment(), null, now), /unavailable/);
  assert.throws(() => planInvoiceAction(A, invoice('draft', { totalCents: 100 }), 'issue', now), /totals/);
  assert.throws(() => planPayment(A, invoice('sent', { paidCents: 1 }), payment(), null, now), /state/);
  assert.throws(() => planPayment(A, invoice('partial', { paidCents: 12000 }), payment(), null, now), /balance/);
  assert.throws(() => planPayment(A, invoice('sent'), payment(), null, new Date(NaN)), /timestamp/);
});

test('an exact recorded and reversed receipt is a distinct terminal outcome, not a no-write or mismatched key', () => {
  const row=invoice('sent',{paidCents:0});
  assert.throws(()=>planPayment(A,row,payment(),existing({reversed:true}),now),PaymentAlreadyReversed);
  for(const more of [{amountCents:4999},{method:'cash'},{invoiceId:uuid(9)},{companyId:B},{idempotencyKey:'other'},{recordedBy:'another-actor'},{reference:'different'}]) {
    assert.throws(()=>planPayment(A,row,payment(),existing({...more,reversed:true}),now),error=>!(error instanceof PaymentAlreadyReversed)&&/idempotency conflict/.test(error.message));
  }
  assert.throws(()=>planPayment(A,row,payment(),existing({reversed:false}),now),/Receipt balance mismatch/);
  assert.equal(planPayment(A,row,payment({idempotencyKey:'fresh-after-reversal'}),null,now).action,'record');
});
