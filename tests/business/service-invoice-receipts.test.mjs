import test from 'node:test';
import assert from 'node:assert/strict';
import { listServiceInvoiceReceipts } from '../../server/modules/business/service-invoice-store.mjs';

// Exercise the real store read with a query double, to model persisted evidence
// the database triggers would normally prevent. PostgreSQL coverage is in
// tests/postgres/tenant-postgres-invoice-receipts.test.mjs.
const companyId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const r1 = '33333333-3333-4333-8333-333333333333';
const r2 = '44444444-4444-4444-8444-444444444444';
const readAt = new Date('2026-12-18T00:00:00Z');
const head = (status, paidCents) => ({ invoiceId, companyId, status, invoiceCurrency: 'AUD', subtotalCents: 10000, taxCents: 1000, totalCents: 11000, paidCents, readAt });
const receipt = (id, amountCents, extra = {}) => ({ receiptId: id, receiptCompanyId: companyId, receiptInvoiceId: invoiceId, amountCents, currency: 'AUD', method: 'payid', recordedAt: new Date('2026-12-17T00:00:00Z'),
  receivedOn: '2026-12-17', reference: 'bank-entry-1', evidenceNote: 'Matched cleared funds', recordedBy: 'staff-1', ...extra });
const none = { receiptId: null, receiptCompanyId: null, receiptInvoiceId: null, amountCents: null, currency: null, method: null, recordedAt: null,
  receivedOn: null, reference: null, evidenceNote: null, recordedBy: null };

function client(rows) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return { rows }; } };
}

test('receipt history returns each recorded receipt once, matching the balance', async () => {
  const db = client([{ ...head('paid', 11000), ...receipt(r1, 6000) }, { ...head('paid', 11000), ...receipt(r2, 5000, { method: 'cash' }) }]);
  const result = await listServiceInvoiceReceipts(db, companyId, invoiceId);
  assert.equal(result.evidence, 'recorded');
  assert.equal(result.receiptCount, 2);
  assert.deepEqual(result.receipts.map((r) => [r.id, r.amountCents, r.method]), [[r1, 6000, 'payid'], [r2, 5000, 'cash']]);
  assert.equal(result.paidCents, 11000);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.receipts));
  // Company and invoice are bound in the query; no idempotency key is read or returned.
  assert.deepEqual(db.calls[0].params, [companyId, invoiceId, 501]);
  assert.match(db.calls[0].sql, /WHERE i\.company_id=\$1 AND i\.id=\$2/);
  assert.doesNotMatch(db.calls[0].sql, /idempotency/);
  assert.equal(JSON.stringify(result).includes('idempotency'), false);
});

test('an invoice with no payments returns an empty recorded history', async () => {
  const result = await listServiceInvoiceReceipts(client([{ ...head('sent', 0), ...none }]), companyId, invoiceId);
  assert.deepEqual({ evidence: result.evidence, count: result.receiptCount, receipts: result.receipts }, { evidence: 'recorded', count: 0, receipts: [] });
});

test('an invoice outside the company is not found', async () => {
  assert.equal(await listServiceInvoiceReceipts(client([]), companyId, invoiceId), null);
});

test('inconsistent ledger evidence is unverified, never a partial list', async () => {
  const cases = [
    [{ ...head('partial', 6000), ...receipt(r1, 5000) }], // ledger sum differs from paid balance
    [{ ...head('partial', 6000), ...none }], // paid balance with no receipt
    [{ ...head('partial', 6000), ...receipt(r1, 6000, { currency: 'USD' }) }],
    [{ ...head('partial', 6000), ...receipt(r1, 6000, { method: 'crypto' }) }],
    [{ ...head('partial', 6000), ...receipt(r1, 6000, { recordedAt: new Date('2027-01-01T00:00:00Z') }) }],
    [{ ...head('partial', 6000), ...receipt(r1, 6000, { evidenceNote: ' ' }) }],
    [{ ...head('partial', 6000), ...receipt(r1, 3000) }, { ...head('partial', 6000), ...receipt(r1, 3000) }], // duplicate id
    [{ ...head('partial', 6000), ...receipt(r1, 6000, { receiptInvoiceId: r2 }) }],
    [{ ...head('sent', 6000), ...receipt(r1, 6000) }], // invalid invoice state
  ];
  for (const rows of cases) {
    const result = await listServiceInvoiceReceipts(client(rows), companyId, invoiceId);
    assert.equal(result.evidence, 'unverified', JSON.stringify(rows));
    assert.equal(result.receipts, null);
    assert.equal(result.receiptCount, null);
  }
});

test('more receipts than the bound are unverified rather than truncated', async () => {
  const rows = Array.from({ length: 501 }, (_, n) => ({ ...head('partial', 501), ...receipt(`${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`, 1) }));
  assert.equal((await listServiceInvoiceReceipts(client(rows), companyId, invoiceId)).evidence, 'unverified');
});

test('a snapshot row from another company or invoice fails closed', async () => {
  await assert.rejects(listServiceInvoiceReceipts(client([{ ...head('sent', 0), ...none, companyId: r2 }]), companyId, invoiceId), /Invalid receipt snapshot/);
  await assert.rejects(listServiceInvoiceReceipts(client([{ ...head('sent', 0), ...none, invoiceId: r2 }]), companyId, invoiceId), /Invalid receipt snapshot/);
  await assert.rejects(listServiceInvoiceReceipts(client([]), companyId, 'not-a-uuid'), TypeError);
});
