/**
 * Durable send record for approved team emails (#489, #1218; tools/customer-email-outbox.ts). The table is faked here
 * by a runner that answers the outbox's own SQL; tests/postgres/tenant-postgres-customer-email-outbox.test.mjs runs the
 * same contract on PostgreSQL.
 * Run: node --test --experimental-transform-types tests/workforce/customer-email-outbox.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCustomerEmailOutbox, customerEmailPayloadSha256, isNamedApprover, providerFromEmailSender,
} from '../../server/workforce/tools/customer-email-outbox.ts';
import { createCustomerEmailSend } from '../../server/workforce/tools/customer-email.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const KEY = 'a'.repeat(64);
const signal = () => new AbortController().signal;

/** Answers INSERT ... ON CONFLICT DO NOTHING, SELECT and UPDATE ... WHERE status = 'claimed' like the table does. */
function fakeTable({ failUpdate = false } = {}) {
  const rows = new Map();
  const k = (company, key) => `${company}:${key}`;
  const runs = [];
  const run = async (companyId, work) => {
    runs.push(companyId);
    return work({
      async query(sql, v) {
        assert.equal(v[0], companyId, 'every statement is pinned to the transaction company');
        if (sql.includes('INSERT INTO public.workforce_customer_email_outbox')) {
          if (rows.has(k(v[0], v[1]))) return { rows: [] };
          rows.set(k(v[0], v[1]), { payload_sha256: v[2], approved_by: v[3], status: 'claimed', provider_message_id: null });
          return { rows: [{ claimed: 1 }] };
        }
        if (sql.startsWith('SELECT')) {
          const row = rows.get(k(v[0], v[1]));
          return { rows: row ? [{ ...row }] : [] };
        }
        if (sql.includes('UPDATE public.workforce_customer_email_outbox')) {
          if (failUpdate) throw new Error('db down');
          const row = rows.get(k(v[0], v[1]));
          if (row && row.status === 'claimed') Object.assign(row, { status: v[2], provider_message_id: v[3] });
          return { rows: [] };
        }
        throw new Error(`unexpected ${sql}`);
      },
    });
  };
  return { rows, run, runs };
}

function message(overrides = {}) {
  return {
    companyId: A, idempotencyKey: KEY, to: 'pat@example.test', subject: 'Your quote', text: 'Hello',
    headers: { 'X-Titan-Source': 'agent-team' }, approvedBy: 'dashboard:owner-1', signal: signal(), ...overrides,
  };
}

function countingProvider(result = { status: 'sent', messageId: 'smtp-1' }) {
  const calls = [];
  return { calls, provider: async (m) => { calls.push(m); if (result instanceof Error) throw result; return result; } };
}

test('a send is recorded before the provider runs, names the approver, and keeps no address or body', async () => {
  const table = fakeTable();
  let seenAtSend = null;
  const provider = async (m) => { seenAtSend = { ...table.rows.get(`${A}:${KEY}`) }; return { status: 'sent', messageId: 'smtp-1' }; };
  const outbox = createCustomerEmailOutbox({ provider, run: table.run });
  assert.deepEqual(await outbox.readReceipt({ companyId: A, idempotencyKey: KEY }), { status: 'absent' });
  assert.deepEqual(await outbox.sendOnce(message()), { status: 'sent', messageId: 'smtp-1' });
  assert.equal(seenAtSend.status, 'claimed', 'the record exists before the email goes');
  const row = table.rows.get(`${A}:${KEY}`);
  assert.equal(row.approved_by, 'dashboard:owner-1');
  assert.equal(row.status, 'sent');
  assert.match(row.payload_sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row).includes('example.test') && !JSON.stringify(row).includes('Hello'));
  assert.deepEqual(await outbox.readReceipt({ companyId: A, idempotencyKey: KEY }), { status: 'sent', messageId: 'smtp-1' });
  assert.deepEqual(await outbox.readReceipt({ companyId: B, idempotencyKey: KEY }), { status: 'absent' }, 'another company sees nothing');
});

test('a repeat with the same key never sends again; a changed message under that key is refused', async () => {
  const table = fakeTable();
  const p = countingProvider();
  const outbox = createCustomerEmailOutbox({ provider: p.provider, run: table.run });
  await outbox.sendOnce(message());
  assert.deepEqual(await outbox.sendOnce(message()), { status: 'sent', messageId: 'smtp-1' });
  assert.deepEqual(await outbox.sendOnce(message({ text: 'Changed' })), { status: 'rejected' });
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].headers['Idempotency-Key'], KEY, 'the provider gets the key too');
});

test('concurrent sends with one key reach the provider once', async () => {
  const table = fakeTable();
  let release;
  const gate = new Promise((r) => { release = r; });
  const calls = [];
  const provider = async (m) => { calls.push(m); await gate; return { status: 'sent', messageId: 'smtp-1' }; };
  const outbox = createCustomerEmailOutbox({ provider, run: table.run });
  const both = Promise.all([outbox.sendOnce(message()), outbox.sendOnce(message())]);
  await new Promise((r) => setImmediate(r));
  release();
  const results = await both;
  assert.equal(calls.length, 1);
  assert.deepEqual(results.map((r) => r.status).sort(), ['sent', 'unknown'], 'the loser sees the first attempt still open');
});

test('no named approver, no send', async () => {
  const table = fakeTable();
  const p = countingProvider();
  const outbox = createCustomerEmailOutbox({ provider: p.provider, run: table.run });
  for (const approvedBy of ['agent-team', ' ', '', undefined, 'x'.repeat(201)]) {
    assert.deepEqual(await outbox.sendOnce(message({ approvedBy })), { status: 'rejected' });
  }
  assert.equal(p.calls.length, 0);
  assert.equal(table.rows.size, 0);
  assert.equal(isNamedApprover('dashboard:owner-1'), true);
});

test('a lost reply, a refusal and an abort are settled once and never resent', async () => {
  for (const [result, expected] of [
    [new Error('socket closed'), 'unknown'],
    [{ status: 'rejected' }, 'rejected'],
    [{ status: 'sent', messageId: '' }, 'unknown'],
    [{ weird: true }, 'unknown'],
  ]) {
    const table = fakeTable();
    const p = countingProvider(result);
    const outbox = createCustomerEmailOutbox({ provider: p.provider, run: table.run });
    assert.equal((await outbox.sendOnce(message())).status, expected);
    assert.equal(table.rows.get(`${A}:${KEY}`).status, expected);
    assert.equal((await outbox.sendOnce(message())).status, expected);
    assert.equal(p.calls.length, 1);
  }
  const table = fakeTable();
  const p = countingProvider();
  const outbox = createCustomerEmailOutbox({ provider: p.provider, run: table.run });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await outbox.sendOnce(message({ signal: controller.signal })), { status: 'unknown' });
  assert.equal(p.calls.length, 0);
  assert.equal((await outbox.sendOnce(message())).status, 'unknown', 'an aborted key is not freed for a second try');
  assert.equal(p.calls.length, 0);
});

test('when the record cannot be settled, the key still reads unknown and is not resent', async () => {
  const table = fakeTable({ failUpdate: true });
  const p = countingProvider();
  const outbox = createCustomerEmailOutbox({ provider: p.provider, run: table.run });
  assert.deepEqual(await outbox.sendOnce(message()), { status: 'sent', messageId: 'smtp-1' });
  assert.deepEqual(await outbox.readReceipt({ companyId: A, idempotencyKey: KEY }), { status: 'unknown' });
  assert.equal((await outbox.sendOnce(message())).status, 'unknown');
  assert.equal(p.calls.length, 1);
});

test('a plain sender counts only a success with a message id; any failure is unknown, never a refusal', async () => {
  assert.deepEqual(await providerFromEmailSender(async () => ({ success: true, messageId: ' <m@x> ' }))(message()), { status: 'sent', messageId: '<m@x>' });
  assert.deepEqual(await providerFromEmailSender(async () => ({ success: true }))(message()), { status: 'unknown' });
  assert.deepEqual(await providerFromEmailSender(async () => ({ success: false, error: 'auth' }))(message()), { status: 'unknown' });
});

test('the digest covers address, subject, text and headers', () => {
  const base = { to: 'a@x.test', subject: 's', text: 't', headers: { h: '1' } };
  const d = customerEmailPayloadSha256(base);
  assert.equal(customerEmailPayloadSha256({ ...base, headers: { h: '1' } }), d);
  for (const change of [{ to: 'b@x.test' }, { subject: 'z' }, { text: 'u' }, { headers: { h: '2' } }]) {
    assert.notEqual(customerEmailPayloadSha256({ ...base, ...change }), d);
  }
});

test('end to end: an approved team email goes once through the outbox with the approver on the record', async () => {
  const table = fakeTable();
  const p = countingProvider();
  const gate = { async check() { return { allowed: true }; }, async recordBlock() {} };
  const db = { async query() { return { rows: [{ email: 'pat@example.test' }] }; } };
  const send = createCustomerEmailSend({ transport: createCustomerEmailOutbox({ provider: p.provider, run: table.run }), gate });
  const first = await send(A, { clientId: 'c1', body: 'Hello' }, db, 'dashboard:manager-2', KEY, signal());
  const again = await send(A, { clientId: 'c1', body: 'Hello' }, db, 'dashboard:manager-2', KEY, signal());
  assert.equal(first.messageId, 'smtp-1');
  assert.deepEqual(again, first);
  assert.equal(p.calls.length, 1);
  assert.equal(table.rows.get(`${A}:${KEY}`).approved_by, 'dashboard:manager-2');
});

test('the outbox needs a provider and a tenant runner', () => {
  assert.throws(() => createCustomerEmailOutbox({ run: fakeTable().run }), /provider/);
  assert.throws(() => createCustomerEmailOutbox({ provider: async () => ({ status: 'unknown' }) }), /tenant runner/);
});

test('the composed tool list carries the email sender to customer_messages.send only when one is given', async () => {
  const { createReadToolDefinitions, createUnavailableReadStore } = await import('../../server/workforce/tools/read-handlers.ts')
    .then(async (m) => ({ ...m, createUnavailableReadStore: (await import('../../server/workforce/runtime/startup.ts')).createUnavailableReadStore }));
  const { GROUP01_CUSTOMER_EMAIL_TIMEOUT_MS } = await import('../../server/workforce/tools/handlers/group-01.ts');
  const store = createUnavailableReadStore();
  const find = (defs) => defs.find((d) => d.id === 'customer_messages.send');
  assert.notEqual(find(createReadToolDefinitions(store)).timeoutMs, GROUP01_CUSTOMER_EMAIL_TIMEOUT_MS);
  const wired = find(createReadToolDefinitions(store, undefined, undefined, undefined, async () => ({ status: 'sent' })));
  assert.equal(wired.timeoutMs, GROUP01_CUSTOMER_EMAIL_TIMEOUT_MS);
});
