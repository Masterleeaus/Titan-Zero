/**
 * Finance Administration reads on canonical records (#489): invoices and payments through withTenant.
 * Pure: a fake tenant pool records every query, so this runs without installed packages or a database.
 * The disposable PostgreSQL test (tests/postgres/tenant-postgres-canonical-finance-reads.test.mjs) runs the real SQL.
 * Run: node --test --experimental-transform-types tests/workforce/canonical-finance-read-store.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  createCanonicalFinanceReadStore, listCanonicalInvoices, getCanonicalInvoice, listCanonicalPayments, centsToAmount,
  CanonicalReadError,
} = await import('../../server/workforce/tools/canonical-finance-read-store.ts');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const INV = '33333333-3333-4333-8333-333333333333';
const CLIENT = '44444444-4444-4444-8444-444444444444';

function invoiceDb(over = {}) {
  return {
    tenant: A, company_id: A, id: INV, client_id: CLIENT, customer_name: 'Synthetic', total_cents: 12345, paid_cents: 2345, currency: 'AUD',
    status: 'partial', issued_at: new Date('2026-12-01T00:00:00Z'), due_at: new Date('2026-12-10T00:00:00Z'), paid_at: null,
    created_at: new Date('2026-11-30T00:00:00Z'), ...over,
  };
}
function paymentDb(over = {}) {
  return {
    tenant: A, company_id: A, id: '44444444-4444-4444-8444-444444444444', invoice_id: INV, amount_cents: 2345,
    currency: 'AUD', method: 'bank_transfer', recorded_at: new Date('2026-12-05T01:02:03Z'), ...over,
  };
}

function fakeDb(rows) {
  const calls = [];
  return {
    calls,
    async query(text, values = []) {
      calls.push({ text, values });
      return { rows: typeof rows === 'function' ? rows(text, values) : rows };
    },
  };
}

function fakePool(rowsFor) {
  const log = [];
  let released = 0;
  return {
    log,
    get released() { return released; },
    async connect() {
      return {
        async query(text, values = []) {
          log.push({ text, values });
          if (/service_invoices|service_invoice_payments/.test(text)) return { rows: rowsFor(text, values) };
          return { rows: [] };
        },
        release() { released += 1; },
      };
    },
  };
}

const bookings = { async listBookings() { return ['b']; }, async getBooking() { return null; } };

test('amounts are exact two-decimal strings from whole cents', () => {
  assert.equal(centsToAmount(0), '0.00');
  assert.equal(centsToAmount(5), '0.05');
  assert.equal(centsToAmount(12345), '123.45');
  assert.equal(centsToAmount(100), '1.00');
  assert.throws(() => centsToAmount(-1), CanonicalReadError);
  assert.throws(() => centsToAmount(1.5), CanonicalReadError);
});

test('invoice list reads canonical service_invoices pinned to the company and maps the row', async () => {
  const db = fakeDb([invoiceDb()]);
  const rows = await listCanonicalInvoices(db, A, { limit: 51 });
  assert.equal(db.calls.length, 1);
  const { text, values } = db.calls[0];
  assert.match(text, /FROM public\.service_invoices i/);
  assert.match(text, /JOIN public\.clients c ON c\.company_id=i\.company_id AND c\.id=i\.client_id/);
  assert.match(text, /i\.company_id=\$1::uuid AND i\.company_id=nullif\(current_setting\('app\.company_id',true\),''\)::uuid/);
  assert.doesNotMatch(text, /FROM (public\.)?invoices\b|payment_transactions/);
  assert.match(text, /ORDER BY coalesce\(i\.issued_at,i\.created_at\) DESC, i\.id LIMIT \$2/);
  assert.deepEqual(values, [A, 51]);
  assert.deepEqual(rows, [{
    companyId: A, id: INV, invoiceNumber: INV, clientId: CLIENT, customerName: 'Synthetic', total: '123.45', outstanding: '100.00',
    currency: 'AUD', status: 'partial', issuedAt: '2026-12-01T00:00:00.000Z', dueAt: '2026-12-10T00:00:00.000Z', paidAt: null,
  }]);
});

test('a draft invoice uses its creation time as issuedAt', async () => {
  const rows = await listCanonicalInvoices(fakeDb([invoiceDb({ status: 'draft', paid_cents: 0, issued_at: null, due_at: null })]), A, { limit: 5 });
  assert.equal(rows[0].issuedAt, '2026-11-30T00:00:00.000Z');
  assert.equal(rows[0].dueAt, null);
});

test('status filters: a stored status is a bound parameter; overdue uses the due date and unpaid balance', async () => {
  const sent = fakeDb([]);
  await listCanonicalInvoices(sent, A, { status: 'sent', limit: 5 });
  assert.match(sent.calls[0].text, /AND i\.status=\$2 /);
  assert.deepEqual(sent.calls[0].values, [A, 'sent', 5]);

  const overdue = fakeDb([]);
  await listCanonicalInvoices(overdue, A, { status: 'overdue', limit: 5 });
  assert.match(overdue.calls[0].text, /i\.status IN \('sent','partial','overdue'\) AND i\.paid_cents<i\.total_cents AND i\.due_at IS NOT NULL AND i\.due_at<now\(\)/);
  assert.match(overdue.calls[0].text, /ORDER BY i\.due_at ASC, i\.id LIMIT \$2/);
  assert.deepEqual(overdue.calls[0].values, [A, 5]);

  await assert.rejects(listCanonicalInvoices(fakeDb([]), A, { status: "paid' OR 1=1", limit: 5 }), CanonicalReadError);
  await assert.rejects(listCanonicalInvoices(fakeDb([]), A, { limit: 0 }), CanonicalReadError);
  await assert.rejects(listCanonicalInvoices(fakeDb([]), A, { limit: 52 }), CanonicalReadError);
});

test('a row from another company, or read outside the pinned tenant, is refused', async () => {
  await assert.rejects(listCanonicalInvoices(fakeDb([invoiceDb({ company_id: B })]), A, { limit: 5 }), /scope mismatch/);
  await assert.rejects(listCanonicalInvoices(fakeDb([invoiceDb({ tenant: '' })]), A, { limit: 5 }), /scope mismatch/);
  await assert.rejects(listCanonicalPayments(fakeDb([paymentDb({ tenant: B })]), A, { limit: 5 }), /scope mismatch/);
  await assert.rejects(listCanonicalInvoices(fakeDb([invoiceDb({ status: 'mystery' })]), A, { limit: 5 }), /Unknown invoice status/);
});

test('invoice get takes only a uuid and returns null when absent', async () => {
  const none = fakeDb([]);
  assert.equal(await getCanonicalInvoice(none, A, 'INV-001'), null);
  assert.equal(none.calls.length, 0);
  const one = fakeDb([invoiceDb()]);
  assert.equal((await getCanonicalInvoice(one, A, INV)).id, INV);
  assert.deepEqual(one.calls[0].values, [A, INV]);
  assert.match(one.calls[0].text, /AND i\.id=\$2::uuid/);
  assert.equal(await getCanonicalInvoice(fakeDb([]), A, INV), null);
  await assert.rejects(getCanonicalInvoice(fakeDb([invoiceDb(), invoiceDb()]), A, INV), /more than one/);
});

test('payments read canonical receipts with their invoice id; other states have none', async () => {
  const db = fakeDb([paymentDb()]);
  const rows = await listCanonicalPayments(db, A, { limit: 10 });
  assert.match(db.calls[0].text, /FROM public\.service_invoice_payments p/);
  assert.match(db.calls[0].text, /p\.company_id=\$1::uuid AND p\.company_id=nullif\(current_setting\('app\.company_id',true\),''\)::uuid/);
  assert.match(db.calls[0].text, /NOT EXISTS\s*\(SELECT 1 FROM public\.service_invoice_payment_reversals r\s+WHERE r\.company_id=p\.company_id AND r\.invoice_id=p\.invoice_id AND r\.payment_id=p\.id\)/);
  assert.deepEqual(db.calls[0].values, [A, 10]);
  assert.deepEqual(rows, [{
    companyId: A, id: '44444444-4444-4444-8444-444444444444', invoiceId: INV, type: 'bank_transfer', amount: '23.45',
    currency: 'AUD', status: 'completed', description: 'Recorded payment', createdAt: '2026-12-05T01:02:03.000Z',
    completedAt: '2026-12-05T01:02:03.000Z',
  }]);
  const pending = fakeDb([paymentDb()]);
  assert.deepEqual(await listCanonicalPayments(pending, A, { status: 'pending', limit: 10 }), []);
  assert.equal(pending.calls.length, 0);
});

test('the store runs every finance read in its own tenant transaction on the restricted role', async () => {
  const pool = fakePool((text) => (/service_invoice_payments/.test(text) ? [paymentDb()] : [invoiceDb()]));
  const store = createCanonicalFinanceReadStore({ pool, bookings, appRole: 'desk_app' });
  await store.listInvoices(A, { limit: 5 });
  await store.getInvoice(A, INV);
  await store.listPayments(A, { limit: 5 });
  const texts = pool.log.map((q) => q.text);
  assert.equal(texts.filter((t) => t === 'BEGIN').length, 3);
  assert.equal(texts.filter((t) => t === 'COMMIT').length, 3);
  assert.equal(texts.filter((t) => t === 'SET LOCAL ROLE "desk_app"').length, 3);
  assert.deepEqual(pool.log.filter((q) => /set_config/.test(q.text)).map((q) => q.values), [['app.company_id', A], ['app.company_id', A], ['app.company_id', A]]);
  assert.equal(pool.released, 3);
  // Each read sits between its tenant setting and its commit.
  for (let i = 0; i < 3; i += 1) assert.deepEqual(texts.slice(i * 5, i * 5 + 5).map((t) => t.split(' ')[0]), ['BEGIN', 'SET', 'SELECT', 'SELECT', 'COMMIT']);
});

test('a refused row rolls the transaction back; a bad company id never reaches the pool', async () => {
  const pool = fakePool(() => [invoiceDb({ company_id: B })]);
  const store = createCanonicalFinanceReadStore({ pool, bookings });
  await assert.rejects(store.listInvoices(A, { limit: 5 }), /scope mismatch/);
  assert.ok(pool.log.some((q) => q.text === 'ROLLBACK'));
  assert.equal(pool.released, 1);
  await assert.rejects(store.listInvoices('not-a-company', { limit: 5 }));
  assert.equal(pool.released, 1);
});

test('booking reads pass through to the given store; construction checks its inputs', async () => {
  const store = createCanonicalFinanceReadStore({ pool: fakePool(() => []), bookings });
  assert.deepEqual(await store.listBookings(A, { limit: 5 }), ['b']);
  assert.equal(await store.getBooking(A, 'x'), null);
  assert.throws(() => createCanonicalFinanceReadStore({ pool: {}, bookings }), /pool/);
  assert.throws(() => createCanonicalFinanceReadStore({ pool: fakePool(() => []), bookings: {} }), /booking store/);
});
