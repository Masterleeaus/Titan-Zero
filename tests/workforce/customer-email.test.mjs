/**
 * Email delivery for customer_messages.send (#489): the address comes from the company's clients row, the shared
 * pre-send gate runs first, failures are fixed codes with no address, and the registry still requires an approval
 * before anything is sent. In-memory fakes only.
 * Run: node --test --experimental-transform-types tests/workforce/customer-email.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerEmailSend, CustomerEmailError, CUSTOMER_EMAIL_DEFAULT_SUBJECT } from '../../server/workforce/tools/customer-email.ts';
import { createGroup01ToolDefinitions, GROUP01_CUSTOMER_EMAIL_TIMEOUT_MS, GROUP01_WRITE_TIMEOUT_MS } from '../../server/workforce/tools/handlers/group-01.ts';
import { createToolRegistry } from '../../server/workforce/runtime/tool-registry.ts';
import { createIdempotencyStore } from '../../server/workforce/runtime/idempotency.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const C2 = '44444444-4444-4444-8444-444444444444';
const ADDRESS = 'pat@example.test';
const KEY = 'a'.repeat(64);
const KEY2 = 'b'.repeat(64);
const signal = () => new AbortController().signal;

function fakeDb(clients) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (!/FROM clients WHERE company_id = \$1 AND id = \$2/.test(sql)) throw new Error(`unexpected query ${sql}`);
      const row = clients.find((c) => c.company_id === params[0] && c.id === params[1]);
      return { rows: row ? [{ email: row.email }] : [] };
    },
  };
}

function fakeGate(block = null) {
  const checks = [];
  const blocks = [];
  return {
    checks,
    blocks,
    async check(input) { checks.push(input); return block ? { allowed: false, reason: block } : { allowed: true }; },
    async recordBlock(record, reason) { blocks.push({ record, reason }); },
  };
}

// Synthetic receipt store, not a production transport. A real adapter must persist/atomically claim this key.
function fakeTransport(result = { status: 'sent', messageId: 'msg-1' }, prior = { status: 'absent' }) {
  const sent = [], reads = [];
  const receipts = new Map();
  const key = (x) => x.companyId + ':' + x.idempotencyKey;
  const transport = {
    async readReceipt(identity) { reads.push(identity); return receipts.get(key(identity)) ?? prior; },
    async sendOnce(message) {
      const k = key(message);
      if (receipts.has(k)) return receipts.get(k);
      sent.push(message);
      // Claim before an external effect. An ambiguous response leaves an unresolved receipt.
      receipts.set(k, { status: 'unknown' });
      if (result instanceof Error) throw result;
      if (result) receipts.set(k, result);
      return result;
    },
  };
  return { sent, reads, receipts, transport };
}

const CLIENTS = [
  { company_id: A, id: C1, email: ` ${ADDRESS} ` },
  { company_id: A, id: C2, email: null },
  { company_id: B, id: C1, email: 'other@example.test' },
];

test('a send needs a transport and the shared pre-send gate', () => {
  assert.throws(() => createCustomerEmailSend({ gate: fakeGate() }), /durable receipt/);
  assert.throws(() => createCustomerEmailSend({ send: async () => ({ success: true }), gate: fakeGate() }), /durable receipt/);
  assert.throws(() => createCustomerEmailSend({ transport: fakeTransport().transport }), /pre-send gate/);
});

test('the address comes from this company\'s clients row, the gate runs first, and the result holds no address', async () => {
  const db = fakeDb(CLIENTS);
  const gate = fakeGate();
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate });
  const result = await send(A, { clientId: C1, body: 'Hello', subject: 'Following up on your quote' }, db, 'owner-1', KEY, signal());
  assert.deepEqual(result, { status: 'sent', sent: true, channel: 'email', messageId: 'msg-1' });
  assert.deepEqual(db.queries[0].params, [A, C1]);
  assert.deepEqual(gate.checks, [{ companyId: A, channel: 'email', address: ADDRESS, surface: 'inbox', actorId: 'owner-1' }]);
  assert.equal(t.sent.length, 1);
  const { signal: sentSignal, ...message } = t.sent[0];
  assert.equal(sentSignal.aborted, false);
  assert.deepEqual(message, { companyId: A, idempotencyKey: KEY, to: ADDRESS, subject: 'Following up on your quote', text: 'Hello', headers: { 'X-Titan-Source': 'agent-team' }, approvedBy: 'owner-1' });
  assert.ok(!JSON.stringify(result).includes('example.test'));

  const plain = await send(A, { clientId: C1, body: 'Hello' }, db, 'owner-1', KEY2, signal());
  assert.equal(plain.messageId, 'msg-1');
  assert.equal(t.sent[1].subject, CUSTOMER_EMAIL_DEFAULT_SUBJECT);
});

async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CustomerEmailError);
    assert.ok(!error.message.includes('example.test'), 'no address in the error');
    return [error.code, error.detail];
  }
  assert.fail('expected a refusal');
}

test('refusals are fixed codes, and nothing reaches the transport', async () => {
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate() });
  assert.deepEqual(await failure(send(A, { clientId: C1, body: 'x' }, undefined, 'a', KEY, signal())), ['database_unavailable', null]);
  assert.deepEqual(await failure(send(A, { clientId: '55555555-5555-4555-8555-555555555555', body: 'x' }, fakeDb(CLIENTS), 'a', KEY, signal())), ['client_not_found', null]);
  assert.deepEqual(await failure(send(A, { clientId: C2, body: 'x' }, fakeDb(CLIENTS), 'a', KEY, signal())), ['client_has_no_email', null]);
  const bad = fakeDb([{ company_id: A, id: C1, email: 'not an address' }]);
  assert.deepEqual(await failure(send(A, { clientId: C1, body: 'x' }, bad, 'a', KEY, signal())), ['client_has_no_email', null]);
  assert.equal(t.sent.length, 0);
});

test('a gate block is recorded and refuses the send', async () => {
  const gate = fakeGate('opted_out');
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate });
  assert.deepEqual(await failure(send(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'owner-1', KEY, signal())), ['send_blocked', 'opted_out']);
  assert.equal(gate.blocks.length, 1);
  assert.equal(gate.blocks[0].reason, 'opted_out');
  assert.equal(t.sent.length, 0);
});

test('confirmed rejection is distinct from unknown delivery; no provider text leaks', async () => {
  const rejected = createCustomerEmailSend({ transport: fakeTransport({ status: 'rejected' }).transport, gate: fakeGate() });
  assert.deepEqual(await failure(rejected(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'a', KEY, signal())), ['send_rejected', null]);
  for (const result of [{ status: 'unknown' }, new Error(`boom ${ADDRESS}`), null]) {
    const t = fakeTransport(result);
    const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate() });
    for (let i = 0; i < 2; i++) {
      await assert.rejects(() => send(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'a', KEY, signal()),
        (e) => e instanceof CustomerEmailError && e.code === 'delivery_unknown' && e.transient === true && !e.message.includes(ADDRESS));
    }
    assert.equal(t.sent.length, 1, 'unknown receipt is reconciled, never submitted again');
  }
});

test('missing key, aborted dispatch and unreadable receipt never reach the provider', async () => {
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate() });
  assert.deepEqual(await failure(send(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'a', undefined, signal())), ['missing_idempotency_key', null]);
  const aborted = new AbortController(); aborted.abort();
  assert.deepEqual(await failure(send(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'a', KEY, aborted.signal)), ['dispatch_aborted', null]);
  const unreadable = createCustomerEmailSend({ transport: { ...t.transport, readReceipt: async () => { throw Error('offline'); } }, gate: fakeGate() });
  assert.deepEqual(await failure(unreadable(A, { clientId: C1, body: 'x' }, fakeDb(CLIENTS), 'a', KEY, signal())), ['delivery_unknown', null]);
  assert.equal(t.sent.length, 0);
});

test('receipt replay avoids a second send and does not cross companies', async () => {
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate() });
  const db = fakeDb(CLIENTS);
  const payload = { clientId: C1, body: 'x' };
  const first = await send(A, payload, db, 'a', KEY, signal());
  assert.deepEqual(await send(A, payload, undefined, 'a', KEY, signal()), first);
  assert.equal(t.sent.length, 1);
  await send(B, payload, db, 'a', KEY, signal());
  assert.equal(t.sent.length, 2);
  assert.equal(t.sent[1].to, 'other@example.test');
});

function sendDefinition(options) {
  return createGroup01ToolDefinitions(options).find((d) => d.id === 'customer_messages.send');
}
const ctx = (companyId) => ({ companyId, idempotencyKey: KEY, signal: signal(), humanActorId: 'owner-1' });

test('customer_messages.send emails through the wired sender, and stays not implemented otherwise', async () => {
  const t = fakeTransport();
  const wired = sendDefinition({ db: fakeDb(CLIENTS), customerEmail: createCustomerEmailSend({ transport: t.transport, gate: fakeGate() }) });
  assert.equal(wired.timeoutMs, GROUP01_CUSTOMER_EMAIL_TIMEOUT_MS);
  assert.deepEqual(wired.schema.subject, { type: 'string', required: false });
  const out = await wired.handler({ clientId: C1, channel: 'email', body: 'Hi', subject: 'Invoice reminder' }, ctx(A));
  assert.equal(out.status, 'sent');
  assert.equal(t.sent[0].subject, 'Invoice reminder');
  const sms = await wired.handler({ clientId: C1, channel: 'sms', body: 'Hi' }, ctx(A));
  assert.equal(sms.status, 'not_implemented');
  assert.equal(t.sent.length, 1);

  const unwired = sendDefinition({ db: fakeDb(CLIENTS) });
  assert.equal(unwired.timeoutMs, GROUP01_WRITE_TIMEOUT_MS);
  assert.equal((await unwired.handler({ clientId: C1, channel: 'email', body: 'Hi' }, ctx(A))).status, 'not_implemented');
  await assert.rejects(() => wired.handler({ clientId: C1, channel: 'email', body: 'Hi', to: 'x@example.test' }, ctx(A)));
});

function approvalFixture() {
  const approvals = new Map();
  const gate = {
    async gateAction(req) {
      const id = `ap-${approvals.size + 1}`;
      approvals.set(id, { id, companyId: req.companyId, action: req.action, status: 'pending', decidedBy: null, paramsSha256: req.context.paramsSha256, executed: false });
      return { status: 'pending', approval: { id } };
    },
    async readApproval(companyId, id) { const a = approvals.get(id); return a ? { ...a } : null; },
    async claimApproval(companyId, id) {
      const a = approvals.get(id);
      if (!a || a.status !== 'approved' || a.executed) return false;
      a.executed = true;
      return true;
    },
  };
  return { approvals, gate };
}

test('the registry asks for an approval first, and sends once only after a person approves', async () => {
  const { approvals, gate } = approvalFixture();
  const registry = createToolRegistry({ gate, redact: (v) => v, audit: { record: async () => {} }, idempotencyStore: createIdempotencyStore() });
  const t = fakeTransport();
  registry.register(sendDefinition({ db: fakeDb(CLIENTS), customerEmail: createCustomerEmailSend({ transport: t.transport, gate: fakeGate() }) }));
  const actor = { kind: 'agent', agentId: 'quotes', roleId: 'quote-follow-up', autonomy: 'auto' };
  const params = { clientId: C1, channel: 'email', subject: 'Following up on your quote', body: 'Hi' };
  const first = await registry.invoke({ companyId: A, toolId: 'customer_messages.send', params, actor, runId: 'run-1', callIndex: 0 });
  assert.equal(first.outcome, 'awaiting_approval');
  assert.equal(t.sent.length, 0, 'nothing is sent before the approval');
  approvals.get(first.approvalId).status = 'approved';
  approvals.get(first.approvalId).decidedBy = 'dashboard:owner-1';
  const second = await registry.invoke({ companyId: A, toolId: 'customer_messages.send', params, actor, approvalId: first.approvalId, runId: 'run-1', callIndex: 0 });
  assert.equal(second.outcome, 'executed');
  assert.equal(t.sent.length, 1);
  const third = await registry.invoke({ companyId: A, toolId: 'customer_messages.send', params, actor, approvalId: first.approvalId, runId: 'run-1', callIndex: 1 });
  assert.notEqual(third.outcome, 'executed');
  assert.equal(t.sent.length, 1, 'one approval sends once');
  assert.match(t.sent[0].idempotencyKey, /^[a-f0-9]{64}$/);
  // The send names the person who approved it, from the verified approval record, not the agent.
  assert.equal(t.sent[0].approvedBy, 'dashboard:owner-1');
});

test('the registry retries an ambiguous keyed write by reconciling, not resending', async () => {
  const { approvals, gate } = approvalFixture();
  const registry = createToolRegistry({
    gate, redact: (v) => v, audit: { record: async () => {} },
    idempotencyStore: createIdempotencyStore(),
  });
  const t = fakeTransport(new Error('provider response lost'));
  registry.register(sendDefinition({ db: fakeDb(CLIENTS), customerEmail: createCustomerEmailSend({ transport: t.transport, gate: fakeGate() }) }));
  const input = {
    companyId: A, toolId: 'customer_messages.send',
    params: { clientId: C1, channel: 'email', body: 'Hi' },
    actor: { kind: 'agent', agentId: 'quotes', roleId: 'quote-follow-up', autonomy: 'auto' },
    runId: 'run-ambiguous', callIndex: 0,
  };
  const first = await registry.invoke(input);
  assert.equal(first.outcome, 'awaiting_approval');
  approvals.get(first.approvalId).status = 'approved';
  approvals.get(first.approvalId).decidedBy = 'dashboard:owner-1';
  const result = await registry.invoke({ ...input, approvalId: first.approvalId });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.uncertain, true);
  assert.equal(result.transient, false, 'the run must not retry an uncertain write');
  assert.ok(t.reads.length > 1, 'the keyed retry loop actually ran');
  assert.equal(new Set(t.reads.map((x) => x.idempotencyKey)).size, 1);
  assert.equal(t.sent.length, 1);
});

test('concurrent same-key deliveries use one synthetic transport claim', async () => {
  const t = fakeTransport();
  const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate() });
  const db = fakeDb(CLIENTS);
  const input = { clientId: C1, body: 'x' };
  const results = await Promise.all([
    send(A, input, db, 'a', KEY, signal()),
    send(A, input, db, 'a', KEY, signal()),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(t.sent.length, 1);
});

test('with no executor, the address is read in its own short tenant transaction', async () => {
  const t = fakeTransport();
  const db = fakeDb(CLIENTS);
  const opened = [];
  const readDb = async (companyId, work) => { opened.push(companyId); return work(db); };
  const send = createCustomerEmailSend({ transport: t.transport, gate: fakeGate(), readDb });
  const result = await send(A, { clientId: C1, body: 'Hello' }, undefined, 'dashboard:owner-1', KEY, signal());
  assert.equal(result.status, 'sent');
  assert.deepEqual(opened, [A]);
  assert.deepEqual(db.queries[0].params, [A, C1]);
  assert.equal(t.sent[0].approvedBy, 'dashboard:owner-1');

  const broken = createCustomerEmailSend({ transport: fakeTransport().transport, gate: fakeGate(), readDb: async () => { throw new Error('db down'); } });
  assert.deepEqual(await failure(broken(A, { clientId: C1, body: 'x' }, undefined, 'a', KEY2, signal())), ['database_unavailable', null]);
});
