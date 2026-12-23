import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { newShareToken, isShareToken, hashShareToken, createServiceInvoiceShareLink, revokeServiceInvoiceShareLink, readServiceInvoiceShareLink, readSharedServiceInvoice, SHARE_LINK_DAYS } from '../../server/modules/business/service-invoice-share-store.mjs';
import { isUnchangedBusinessRow } from '../../server/modules/business/business-mutation-result.mjs';

// Real store module with a scripted query double. Persistence, RLS and triggers are covered by
// tests/postgres/tenant-postgres-invoice-share-links.test.mjs.
const companyId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const linkId = '33333333-3333-4333-8333-333333333333';
const created = new Date('2026-12-22T00:00:00Z'), expires = new Date('2027-03-22T00:00:00Z');
const token = 'A'.repeat(43);

function client(handlers) {
  const calls = [];
  return { calls, async query(sql, params) {
    calls.push({ sql, params });
    for (const [match, rows] of handlers) if (match.test(sql)) return { rows: typeof rows === 'function' ? rows(params) : rows };
    throw Error('Unexpected query: ' + sql);
  } };
}

test('share tokens are 256-bit url-safe secrets stored only as SHA-256', () => {
  const t = newShareToken();
  assert.ok(isShareToken(t));
  assert.notEqual(newShareToken(), t);
  assert.equal(hashShareToken(t), createHash('sha256').update(t).digest('hex'));
  for (const bad of ['', 'A'.repeat(42), 'A'.repeat(44), 'A'.repeat(42) + '/', null]) assert.throws(() => hashShareToken(bad), TypeError);
});

test('making a link locks the invoice, revokes the old link and returns the secret once', async () => {
  const db = client([
    [/FOR UPDATE/, [{ id: invoiceId, status: 'sent' }]],
    [/^UPDATE public\.service_invoice_share_links/, [{ id: '44444444-4444-4444-8444-444444444444' }]],
    [/^INSERT INTO public\.service_invoice_share_links/, [{ id: linkId, invoiceId, createdAt: created, expiresAt: expires }]],
  ]);
  const result = await createServiceInvoiceShareLink(db, companyId, invoiceId, 'owner-1', token);
  assert.deepEqual({ ...result }, { id: linkId, invoiceId, createdAt: created, expiresAt: expires, token, replacedLinks: 1 });
  const insert = db.calls.find(c => /^INSERT/.test(c.sql));
  assert.deepEqual(insert.params, [companyId, invoiceId, hashShareToken(token), 'owner-1', SHARE_LINK_DAYS]);
  assert.equal(insert.params.includes(token), false, 'the secret itself is never written');
  assert.deepEqual(db.calls.map(c => c.sql.split(/\s/)[0]), ['SELECT', 'UPDATE', 'INSERT']);
});

test('a draft invoice cannot be shared and a missing invoice is not found', async () => {
  await assert.rejects(createServiceInvoiceShareLink(client([[/FOR UPDATE/, [{ id: invoiceId, status: 'draft' }]]]), companyId, invoiceId, 'owner-1', token),
    e => e.status === 409 && /Issue the invoice/.test(e.message));
  assert.equal(await createServiceInvoiceShareLink(client([[/FOR UPDATE/, []]]), companyId, invoiceId, 'owner-1', token), null);
  await assert.rejects(createServiceInvoiceShareLink(client([]), companyId, 'nope', 'owner-1', token), TypeError);
  await assert.rejects(createServiceInvoiceShareLink(client([]), companyId, invoiceId, '', token), TypeError);
});

test('revoking with no open link is a no-op that is not audited', async () => {
  const none = await revokeServiceInvoiceShareLink(client([[/FOR UPDATE/, [{ id: invoiceId, status: 'paid' }]], [/^UPDATE/, []]]), companyId, invoiceId, 'owner-1');
  assert.equal(none.revoked, false); assert.ok(isUnchangedBusinessRow(none));
  const done = await revokeServiceInvoiceShareLink(client([[/FOR UPDATE/, [{ id: invoiceId, status: 'paid' }]], [/^UPDATE/, [{ id: linkId, invoiceId, createdAt: created, expiresAt: expires }]]]), companyId, invoiceId, 'owner-1');
  assert.equal(done.revoked, true); assert.equal(done.id, linkId); assert.equal(isUnchangedBusinessRow(done), false);
});

test('link status never includes the secret or its hash', async () => {
  const status = await readServiceInvoiceShareLink(client([[/LEFT JOIN/, [{ invoice: invoiceId, id: linkId, invoiceId, createdAt: created, expiresAt: expires, expired: false }]]]), companyId, invoiceId);
  assert.deepEqual(JSON.parse(JSON.stringify(status)), { invoiceId, link: { id: linkId, invoiceId, createdAt: created.toISOString(), expiresAt: expires.toISOString(), expired: false } });
  assert.deepEqual({ ...(await readServiceInvoiceShareLink(client([[/LEFT JOIN/, [{ invoice: invoiceId, id: null }]]]), companyId, invoiceId)) }, { invoiceId, link: null });
  assert.equal(await readServiceInvoiceShareLink(client([[/LEFT JOIN/, []]]), companyId, invoiceId), null);
});

const invoiceRow = (extra = {}) => ({ id: invoiceId, companyId, status: 'partial', currency: 'AUD', subtotalCents: 15000, taxCents: 1500, totalCents: 16500,
  paidCents: 6000, dueAt: new Date('2027-01-10T00:00:00Z'), issuedAt: created, paidAt: null, businessName: ' Sparkle Cleaning ', ...extra });
const instructionRows = [{ invoiceId, companyId, invoiceStatus: 'partial', invoiceCurrency: 'AUD', method: 'payid', version: 1, enabled: true, currency: 'AUD',
  recipientName: 'Sparkle Cleaning Pty Ltd', payidValue: 'pay@example.test', bankBsb: null, bankAccountNumber: null, paymentTerms: '7 days' }];
function viewClient({ link = [{ invoiceId, expiresAt: expires }], invoice = [invoiceRow()], instructions = instructionRows } = {}) {
  return client([
    [/FROM public\.service_invoice_share_links/, link],
    [/JOIN public\.companies/, invoice],
    [/service_invoice_payment_instructions/, instructions],
  ]);
}

test('the customer view shows amounts and issue-time instructions only', async () => {
  const db = viewClient();
  const view = await readSharedServiceInvoice(db, companyId, token);
  assert.equal(view.contract, 'customer-invoice-view.v1');
  assert.equal(view.businessName, 'Sparkle Cleaning');
  assert.equal(view.balanceCents, 10500);
  assert.deepEqual(view.payment.methods.map(m => [m.method, m.payidValue]), [['payid', 'pay@example.test']]);
  const json = JSON.stringify(view);
  for (const hidden of ['clientId', 'quoteId', 'workOrderId', 'version', 'recordedBy', 'token', token]) assert.equal(json.includes(hidden), false, hidden);
  const lookup = db.calls[0];
  assert.deepEqual(lookup.params, [companyId, hashShareToken(token)]);
  assert.match(lookup.sql, /revoked_at IS NULL AND expires_at>now\(\)/);
});

test('every refused link, draft or inconsistent invoice gives the same null', async () => {
  assert.equal(await readSharedServiceInvoice(viewClient({ link: [] }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({ invoice: [] }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({ invoice: [invoiceRow({ status: 'draft', paidCents: 0 })] }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({ invoice: [invoiceRow({ paidCents: 20000 })] }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({ invoice: [invoiceRow({ companyId: invoiceId })] }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({ invoice: [invoiceRow({ businessName: ' ' })] }), companyId, token), null);
  await assert.rejects(readSharedServiceInvoice(viewClient(), companyId, 'short'), TypeError);
});

test('a void invoice shows nothing to pay and no instructions', async () => {
  const view = await readSharedServiceInvoice(viewClient({ invoice: [invoiceRow({ status: 'void', paidCents: 0 })],
    instructions: instructionRows.map(r => ({ ...r, invoiceStatus: 'void' })) }), companyId, token);
  assert.equal(view.balanceCents, 0);
  assert.deepEqual({ evidence: view.payment.evidence, methods: view.payment.methods }, { evidence: 'not_payable', methods: [] });
});

test('a concurrent status change between invoice and instruction reads refuses contradictory evidence', async () => {
  // A contradictory projection must never lead to payment instructions on a terminal invoice.
  assert.equal(await readSharedServiceInvoice(viewClient({
    invoice: [invoiceRow({ status: 'void', paidCents: 0 })], instructions: instructionRows,
  }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({
    invoice: [invoiceRow({ status: 'paid', paidCents: 16500, paidAt: created })], instructions: instructionRows,
  }), companyId, token), null);
  assert.equal(await readSharedServiceInvoice(viewClient({
    instructions: instructionRows.map(row => ({ ...row, invoiceStatus: 'paid' })),
  }), companyId, token), null);
});
