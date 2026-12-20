import test from 'node:test';
import assert from 'node:assert/strict';
import { recordServicePayment } from '../../server/modules/business/service-invoice-store.mjs';

const companyId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const paymentId = '33333333-3333-4333-8333-333333333333';
const transactionTime = new Date('2026-12-16T00:00:00Z');
const payment = { amountCents: 5000, currency: 'AUD', method: 'payid', idempotencyKey: 'receipt_1',
  receivedOn: '2026-12-15', reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', confirmedReceived: true };
const actorId = 'staff-1';
const receipt = { ...payment, recordedBy: actorId, id: paymentId, companyId, invoiceId };
const invoice = (status, paidCents) => ({ id: invoiceId, companyId, status, currency: 'AUD', subtotalCents: 10000, taxCents: 1000, totalCents: 11000, paidCents, transactionTime, dueAt: null });

// Exercise the real store and lifecycle modules, using an explicit transaction
// double to model inconsistent persisted evidence without disabling DB guards.
function transaction(row, existing = receipt) {
  const calls = [];
  return { calls, async query(sql, params) {
    calls.push({ sql, params });
    if (sql.includes('FROM service_invoices') && sql.endsWith('FOR UPDATE')) {
      assert.deepEqual(params, [companyId, invoiceId]);
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('FROM service_invoice_payments')) {
      assert.deepEqual(params, [companyId, invoiceId, payment.idempotencyKey]);
      return { rows: existing ? [existing] : [] };
    }
    assert.fail('Unexpected query; replay must not write or create a second receipt');
  } };
}

for (const [status, paid] of [['draft', 0], ['sent', 0], ['void', 0], ['overdue', 0], ['partial', 4999], ['overdue', 4999]]) {
  test(`inconsistent exact receipt replay fails closed: ${status}, paid ${paid}`, async () => {
    const client = transaction(invoice(status, paid));
    await assert.rejects(recordServicePayment(client, companyId, invoiceId, payment, actorId), /Receipt balance mismatch/);
    assert.equal(client.calls.length, 2);
  });
}
for (const [status, paid] of [['partial', 5000], ['overdue', 5000], ['partial', 10000], ['paid', 11000]]) {
  test(`consistent historical replay returns original receipt only: ${status}, paid ${paid}`, async () => {
    const client = transaction(invoice(status, paid));
    assert.deepEqual(await recordServicePayment(client, companyId, invoiceId, payment, actorId), { created: false, paymentId });
    assert.equal(client.calls.length, 2);
  });
}
test('foreign invoice evidence is rejected before reading receipts', async () => {
  const client = transaction(null);
  assert.equal(await recordServicePayment(client, companyId, invoiceId, payment, actorId), null);
  assert.equal(client.calls.length, 1);
});
test('same key with different amount still reports idempotency conflict', async () => {
  const client = transaction(invoice('paid', 11000), { ...receipt, amountCents: 4000 });
  await assert.rejects(recordServicePayment(client, companyId, invoiceId, payment, actorId), /idempotency conflict/);
  assert.equal(client.calls.length, 2);
});
