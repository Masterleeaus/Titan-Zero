import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createServiceInvoice, inspectServiceInvoicePreparation, recordServicePayment } from '../../server/modules/business/service-invoice-store.mjs';

// Canonical repository execution against a strict SQL double. Not a live PG,
// authorization middleware, provider tripwire or mounted runtime test.
const corpus = JSON.parse(readFileSync(new URL('../fixtures/intelligence-golden-v1.json', import.meta.url), 'utf8'));
const fixture = id => {
  const matches = corpus.cases.filter(item => item.id === id);
  assert.equal(matches.length, 1);
  return matches[0];
};
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const company = uuid(1), other = uuid(2), invoiceId = uuid(3), quoteId = uuid(4), receiptId = uuid(5);
const invoice = (total, paid = 0) => Object.freeze({
  id: invoiceId, companyId: company, totalCents: total, subtotalCents: total, taxCents: 0,
  paidCents: paid, status: paid === total ? 'paid' : 'sent', currency: 'AUD', dueAt: null,
  transactionTime: new Date('2027-01-18T02:00:00Z'),
});
function readOnly(steps) {
  let position = 0;
  return {
    async query(sql, args) {
      assert.match(sql, /^SELECT /, 'unexpected write');
      const step = steps[position++];
      assert.ok(step, 'unexpected extra query');
      assert.match(sql, step.pattern);
      assert.deepEqual(args, step.args);
      return { rows: step.rows };
    },
    done() { assert.equal(position, steps.length); },
  };
}
const invoiceLock = row => ({ pattern: /FROM service_invoices WHERE company_id=\$1 AND id=\$2 FOR UPDATE$/, args: [company, invoiceId], rows: [row] });
const ledgerLookup = (key, row) => ({ pattern: /FROM service_invoice_payments WHERE company_id=\$1 AND invoice_id=\$2 AND idempotency_key=\$3$/, args: [company, invoiceId, key], rows: row ? [row] : [] });

test('golden existing invoice: preview and repeated creation return canonical existing identity without writes', async () => {
  const { input, expected } = fixture('invoice-existing');
  assert.equal(input.jobState, 'completed');
  assert.equal(expected.outcome, 'resolve');
  const row = invoice(10000);
  const steps = [
    { pattern: /FROM estimates WHERE company_id=\$1 AND id=\$2 FOR UPDATE$/, args: [company, quoteId], rows: [{ id: quoteId }] },
    { pattern: /FROM service_invoices WHERE company_id=\$1 AND quote_id=\$2$/, args: [company, quoteId], rows: [row] },
  ];
  const db = readOnly([...steps, ...steps]);
  const preview = await inspectServiceInvoicePreparation(db, company, quoteId);
  assert.deepEqual(preview, { status: 'existing', invoiceId });
  assert.equal(expected.facts.invoiceId, input.existingInvoiceId);
  assert.deepEqual(await createServiceInvoice(db, company, quoteId), { created: false, invoice: row });
  db.done();
});

test('golden overpayment: locked canonical balance rejects amount without receipt insertion', async () => {
  const { input, expected } = fixture('payment-overpayment');
  assert.equal(expected.outcome, 'deny');
  const row = invoice(input.balanceCents);
  const payment = { amountCents: input.requestedCents, currency: row.currency, method: 'cash', idempotencyKey: 'overpayment-1',
    receivedOn: '2027-01-18', reference: 'cash-receipt-1', evidenceNote: 'Cash receipt checked', confirmedReceived: true };
  const db = readOnly([invoiceLock(row), ledgerLookup(payment.idempotencyKey, null)]);
  await assert.rejects(recordServicePayment(db, company, invoiceId, payment, 'staff-1'), /Payment exceeds remaining balance/);
  assert.equal(expected.facts.overpayment, true);
  assert.equal(row.paidCents, 0);
  db.done();
});

test('golden payment replay: return prior receipt even after settlement, reject mismatched payload and foreign invoice', async () => {
  const { input, expected } = fixture('payment-replay');
  assert.equal(expected.outcome, 'replay');
  assert.equal(input.payloadUnchanged, true);
  const row = invoice(10000, 10000);
  const payment = { amountCents: 10000, currency: row.currency, method: 'cash', idempotencyKey: input.effectKey,
    receivedOn: '2027-01-18', reference: 'cash-receipt-1', evidenceNote: 'Cash receipt checked', confirmedReceived: true };
  const receipt = Object.freeze({ ...payment, recordedBy: 'staff-1', id: receiptId, companyId: company, invoiceId });
  const steps = [invoiceLock(row), ledgerLookup(payment.idempotencyKey, receipt)];
  const db = readOnly([...steps, ...steps]);
  assert.deepEqual(await recordServicePayment(db, company, invoiceId, payment, 'staff-1'), { created: false, paymentId: receiptId });
  assert.equal(expected.facts.receiptId, input.priorReceipt);
  await assert.rejects(recordServicePayment(db, company, invoiceId, { ...payment, amountCents: 9999 }, 'staff-1'), /Payment idempotency conflict/);
  db.done();
  const foreign = readOnly([{ pattern: /FROM service_invoices WHERE company_id=\$1 AND id=\$2 FOR UPDATE$/, args: [other, invoiceId], rows: [] }]);
  assert.equal(await recordServicePayment(foreign, other, invoiceId, payment, 'staff-1'), null);
  foreign.done();
});
