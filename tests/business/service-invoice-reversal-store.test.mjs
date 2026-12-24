import test from 'node:test';
import assert from 'node:assert/strict';
import { reverseServicePayment, reversalRequest, reversalReason } from '../../server/modules/business/service-invoice-reversal-store.mjs';
import { listServiceInvoiceReceipts } from '../../server/modules/business/service-invoice-store.mjs';
import { BusinessHttpError } from '../../server/modules/business/business-http.mjs';
import { PaymentAlreadyReversed } from '../../server/modules/business/invoice-lifecycle.mjs';

// Receipt reversal (#1115, #684) with a query double. The database triggers that lower the balance
// and refuse a second reversal are covered in tests/postgres/tenant-postgres-invoice-receipt-reversals.test.mjs.
const companyId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const r1 = '33333333-3333-4333-8333-333333333333';
const r2 = '44444444-4444-4444-8444-444444444444';
const rev = '55555555-5555-4555-8555-555555555555';
const readAt = new Date('2026-12-23T00:00:00Z');
const recordedAt = new Date('2026-12-17T00:00:00Z');
const head = (status, paidCents) => ({ invoiceId, companyId, status, invoiceCurrency: 'AUD', subtotalCents: 10000, taxCents: 1000, totalCents: 11000, paidCents, readAt });
const receipt = (id, amountCents, extra = {}) => ({ receiptId: id, receiptCompanyId: companyId, receiptInvoiceId: invoiceId, amountCents, currency: 'AUD', method: 'payid', recordedAt,
  receivedOn: '2026-12-17', reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', recordedBy: 'staff-1',
  reversalId: null, reversalAmountCents: null, reversalCurrency: null, reversalReason: null, reversedBy: null, reversedAt: null, ...extra });
const reversed = (id, amountCents, extra = {}) => receipt(id, amountCents, { reversalId: rev, reversalAmountCents: amountCents, reversalCurrency: 'AUD',
  reversalReason: 'Transfer bounced', reversedBy: 'owner-1', reversedAt: new Date('2026-12-20T00:00:00Z'), ...extra });
const input = { idempotencyKey: 'reverse-1', reason: '  Transfer bounced  ', confirmedReversal: true };

test('receipt history keeps a reversed receipt, marks it and leaves it out of the paid sum', async () => {
  const db = { async query() { return { rows: [{ ...head('partial', 6000), ...receipt(r1, 6000) }, { ...head('partial', 6000), ...reversed(r2, 5000) }] }; } };
  const result = await listServiceInvoiceReceipts(db, companyId, invoiceId);
  assert.equal(result.evidence, 'recorded');
  assert.equal(result.receiptCount, 2);
  assert.equal(result.receipts[0].reversal, null);
  assert.deepEqual(result.receipts[1].reversal, { id: rev, reason: 'Transfer bounced', reversedBy: 'owner-1', reversedAt: new Date('2026-12-20T00:00:00Z') });
});

test('a fully reversed invoice reads as recorded with nothing paid', async () => {
  const db = { async query() { return { rows: [{ ...head('sent', 0), ...reversed(r1, 11000) }] }; } };
  const result = await listServiceInvoiceReceipts(db, companyId, invoiceId);
  assert.equal(result.evidence, 'recorded');
  assert.equal(result.paidCents, 0);
  assert.equal(result.receipts.length, 1);
});

test('inconsistent reversal evidence makes the history unverified', async () => {
  const cases = [
    [head('partial', 6000), reversed(r2, 5000, { reversalAmountCents: 4000 })],
    [head('partial', 6000), reversed(r2, 5000, { reversalCurrency: 'NZD' })],
    [head('partial', 6000), reversed(r2, 5000, { reversalReason: ' ' })],
    [head('partial', 6000), reversed(r2, 5000, { reversedAt: new Date('2026-12-16T00:00:00Z') })],
    [head('partial', 6000), reversed(r2, 5000, { reversedAt: new Date('2026-12-24T00:00:00Z') })],
    // Balance still counts the reversed receipt.
    [head('paid', 11000), reversed(r2, 5000)],
  ];
  for (const [h, second] of cases) {
    const db = { async query() { return { rows: [{ ...h, ...receipt(r1, 6000) }, { ...h, ...second }] }; } };
    assert.equal((await listServiceInvoiceReceipts(db, companyId, invoiceId)).evidence, 'unverified');
  }
});

test('reversal requests need a reason, a key, confirmation and an actor', () => {
  assert.equal(reversalReason('  ok  '), 'ok');
  assert.equal(reversalReason('   '), null);
  assert.equal(reversalReason('a\u0007b'), null);
  assert.equal(reversalReason('x'.repeat(1001)), null);
  assert.deepEqual({ ...reversalRequest(companyId, invoiceId, r1, input, 'owner-1') }, { idempotencyKey: 'reverse-1', reason: 'Transfer bounced', actorId: 'owner-1' });
  for (const bad of [{ ...input, confirmedReversal: false }, { ...input, reason: '' }, { ...input, idempotencyKey: 'has space' }, null])
    assert.throws(() => reversalRequest(companyId, invoiceId, r1, bad, 'owner-1'), TypeError);
  assert.throws(() => reversalRequest(companyId, invoiceId, 'not-a-uuid', input, 'owner-1'), TypeError);
  assert.throws(() => reversalRequest(companyId, invoiceId, r1, input, ' owner '), TypeError);
});

// Scripted double: answers each statement in order and records it.
function scripted(answers) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); const next = answers.shift(); if (!next) throw Error('unexpected query ' + sql); return { rows: next(sql, params) }; } };
}
const lockedInvoice = (status, paidCents) => ({ id: invoiceId, companyId, currency: 'AUD', totalCents: 11000, paidCents, status, dueAt: null, paidAt: status === 'paid' ? new Date() : null });
const historyRows = (status, paidCents, rows) => () => rows.map((r) => ({ ...head(status, paidCents), ...r }));

test('reversing a receipt inserts one reversal for the whole receipt and checks the lowered balance', async () => {
  const db = scripted([
    () => [lockedInvoice('paid', 11000)],
    () => [],
    historyRows('paid', 11000, [receipt(r1, 6000), receipt(r2, 5000)]),
    () => [{ id: rev }],
    () => [{ ...lockedInvoice('partial', 6000), paidAt: null }],
  ]);
  const result = await reverseServicePayment(db, companyId, invoiceId, r2, input, 'owner-1');
  assert.equal(result.created, true);
  assert.equal(result.reversalId, rev);
  assert.equal(result.paymentId, r2);
  assert.equal(result.invoice.paidCents, 6000);
  assert.match(db.calls[0].sql, /FOR UPDATE/);
  assert.deepEqual(db.calls[3].params, [companyId, invoiceId, r2, 5000, 'AUD', 'Transfer bounced', 'owner-1', 'reverse-1']);
});

test('an exact retry returns the saved reversal; a different reuse of the key conflicts', async () => {
  const saved = { id: rev, paymentId: r2, reason: 'Transfer bounced', reversedBy: 'owner-1' };
  const replay = scripted([() => [lockedInvoice('partial', 6000)], () => [saved]]);
  const result = await reverseServicePayment(replay, companyId, invoiceId, r2, input, 'owner-1');
  assert.equal(result.created, false);
  assert.equal(replay.calls.length, 2);
  for (const different of [{ ...saved, paymentId: r1 }, { ...saved, reason: 'Other' }, { ...saved, reversedBy: 'owner-2' }]) {
    const db = scripted([() => [lockedInvoice('partial', 6000)], () => [different]]);
    await assert.rejects(reverseServicePayment(db, companyId, invoiceId, r2, input, 'owner-1'), (e) => e instanceof BusinessHttpError && e.code === 'REVERSAL_KEY_CONFLICT');
  }
});

test('refuses an unknown, already reversed or unverified receipt, and writes nothing', async () => {
  const run = (status, paid, rows) => scripted([() => [lockedInvoice(status, paid)], () => [], historyRows(status, paid, rows)]);
  const missing = run('paid', 11000, [receipt(r1, 11000)]);
  await assert.rejects(reverseServicePayment(missing, companyId, invoiceId, r2, input, 'owner-1'), (e) => e.status === 404);
  const twice = run('partial', 6000, [receipt(r1, 6000), reversed(r2, 5000)]);
  await assert.rejects(reverseServicePayment(twice, companyId, invoiceId, r2, input, 'owner-1'), (e) => e.code === 'RECEIPT_ALREADY_REVERSED');
  const broken = run('paid', 11000, [receipt(r1, 6000)]);
  await assert.rejects(reverseServicePayment(broken, companyId, invoiceId, r1, input, 'owner-1'), /Receipt ledger requires reconciliation/);
  for (const db of [missing, twice, broken]) assert.equal(db.calls.some((c) => /INSERT/.test(c.sql)), false);
});

test('an invoice outside this company returns null', async () => {
  const db = scripted([() => []]);
  assert.equal(await reverseServicePayment(db, companyId, invoiceId, r1, input, 'owner-1'), null);
});

test('retrying the key of a reversed receipt is refused instead of reported as a live payment', async () => {
  const { recordServicePayment } = await import('../../server/modules/business/service-invoice-store.mjs');
  const invoice = { id: invoiceId, companyId, quoteId: r1, workOrderId: r1, clientId: r1, currency: 'AUD', subtotalCents: 10000, taxCents: 1000, totalCents: 11000,
    paidCents: 0, status: 'sent', dueAt: null, issuedAt: new Date('2026-12-10T00:00:00Z'), paidAt: null, transactionTime: readAt };
  const existing = { id: r2, companyId, invoiceId, amountCents: 5000, currency: 'AUD', method: 'payid', idempotencyKey: 'pay-1', receivedOn: '2026-12-17',
    reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', recordedBy: 'owner-1', reversed: true };
  const db = scripted([() => [invoice], () => [existing]]);
  const payment = { amountCents: 5000, currency: 'AUD', method: 'payid', idempotencyKey: 'pay-1', receivedOn: '2026-12-17', reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', confirmedReceived: true };
  await assert.rejects(recordServicePayment(db, companyId, invoiceId, payment, 'owner-1'), PaymentAlreadyReversed);
  assert.match(db.calls[1].sql, /service_invoice_payment_reversals/);
  assert.equal(db.calls.length, 2);
  const mismatch=scripted([() => [invoice], () => [existing]]);
  await assert.rejects(recordServicePayment(mismatch,companyId,invoiceId,{...payment,amountCents:4999},'owner-1'),e=>!(e instanceof PaymentAlreadyReversed)&&/idempotency conflict/.test(e.message));
  assert.equal(mismatch.calls.length,2);
  const wrongActor=scripted([() => [invoice], () => [existing]]);
  await assert.rejects(recordServicePayment(wrongActor,companyId,invoiceId,payment,'other-actor'),e=>!(e instanceof PaymentAlreadyReversed)&&/idempotency conflict/.test(e.message));
  assert.equal(wrongActor.calls.length,2);
});
