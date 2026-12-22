/**
 * Earned autonomy for Agent Team customer emails (#489, #931). Owner decision, 22 December 2026: an email approved as
 * written and sent counts; a declined draft does not count and does not reset. In-memory fakes only; the PostgreSQL
 * writer is covered by tests/postgres/tenant-postgres-team-autonomy-evidence.test.mjs.
 * Run: node --test --experimental-transform-types tests/workforce/team-autonomy-evidence.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry } from '../../server/workforce/runtime/tool-registry.ts';
import { createIdempotencyStore } from '../../server/workforce/runtime/idempotency.ts';
import { createGroup01ToolDefinitions } from '../../server/workforce/tools/handlers/group-01.ts';
import { createCustomerEmailSend } from '../../server/workforce/tools/customer-email.ts';
import { approverUserId } from '../../server/workforce/runtime/team-autonomy-evidence.ts';
import { isTeamEmailAutonomyScope, TEAM_EMAIL_AUTONOMY_POLICY_REVISION } from '../../server/workforce/runtime/team-autonomy-scope.ts';
import { projectAutonomyProgress } from '../../server/modules/approvals/earned-autonomy-dashboard.ts';

const A = '11111111-1111-4111-8111-111111111111';
const C1 = '33333333-3333-4333-8333-333333333333';
const AGENT = { kind: 'agent', agentId: 'quotes', roleId: 'quote-follow-up', autonomy: 'auto' };
const PARAMS = { clientId: C1, channel: 'email', subject: 'Following up on your quote', body: 'Hi' };

function harness({ sendResult = { status: 'sent', messageId: 'msg-1' }, throwing = false } = {}) {
  const approvals = new Map();
  const gate = {
    async gateAction(req) {
      const id = `ap-${approvals.size + 1}`;
      approvals.set(id, { id, companyId: req.companyId, action: req.action, status: 'pending', decidedBy: null,
        paramsSha256: req.context.paramsSha256, executed: false, teamId: req.context.teamId ?? null, teamApproved: false });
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
  const events = [];
  const registry = createToolRegistry({
    gate, redact: (v) => v, audit: { record: async () => {} }, idempotencyStore: createIdempotencyStore(),
    onApprovedTeamSend: async (event) => { events.push(event); if (throwing) throw new Error('evidence store down'); },
  });
  const transport = {
    async readReceipt() { return { status: 'absent' }; },
    async sendOnce() { return sendResult; },
  };
  const db = { async query() { return { rows: [{ email: 'pat@example.test' }] }; } };
  const gateCheck = { async check() { return { allowed: true }; }, async recordBlock() {} };
  const customerEmail = createCustomerEmailSend({ transport, gate: gateCheck });
  registry.register(createGroup01ToolDefinitions({ db, customerEmail }).find((d) => d.id === 'customer_messages.send'));
  const approve = (id, decidedBy = 'dashboard:owner-1') => {
    const a = approvals.get(id);
    a.status = 'approved'; a.decidedBy = decidedBy; a.teamApproved = a.teamId !== null;
  };
  return { registry, approvals, approve, events };
}

async function approvedSend(h, { teamId = 'sales', actor = AGENT, decidedBy, runId = 'run-1' } = {}) {
  const input = { companyId: A, toolId: 'customer_messages.send', params: PARAMS, actor, runId, callIndex: 0, ...(teamId ? { teamId } : {}) };
  const first = await h.registry.invoke(input);
  assert.equal(first.outcome, 'awaiting_approval');
  h.approve(first.approvalId, decidedBy);
  return h.registry.invoke({ ...input, approvalId: first.approvalId });
}

test('an approved, sent team email is reported once, naming the team, the agent and the approver', async () => {
  const h = harness();
  const result = await approvedSend(h);
  assert.equal(result.outcome, 'executed');
  assert.equal(h.events.length, 1);
  const [event] = h.events;
  assert.equal(event.companyId, A);
  assert.equal(event.teamId, 'sales');
  assert.equal(event.producerId, 'quotes');
  assert.equal(event.toolId, 'customer_messages.send');
  assert.equal(event.risk, 'critical');
  assert.equal(event.approvedBy, 'dashboard:owner-1');
  assert.match(event.idempotencyKey, /^[0-9a-f]{64}$/);
});

test('a declined draft, a failed send, a non-team call and a person sending it themselves report nothing', async () => {
  const declined = harness();
  const input = { companyId: A, toolId: 'customer_messages.send', params: PARAMS, actor: AGENT, runId: 'run-1', callIndex: 0, teamId: 'sales' };
  const first = await declined.registry.invoke(input);
  declined.approvals.get(first.approvalId).status = 'rejected';
  declined.approvals.get(first.approvalId).decidedBy = 'dashboard:owner-1';
  assert.notEqual((await declined.registry.invoke({ ...input, approvalId: first.approvalId })).outcome, 'executed');
  assert.equal(declined.events.length, 0, 'a declined draft is never recorded, so it neither counts nor resets');

  const failed = harness({ sendResult: { status: 'rejected' } });
  assert.notEqual((await approvedSend(failed)).outcome, 'executed');
  assert.equal(failed.events.length, 0);

  const noTeam = harness();
  assert.equal((await approvedSend(noTeam, { teamId: null })).outcome, 'executed');
  assert.equal(noTeam.events.length, 0);

  const person = harness();
  const human = { kind: 'human', userId: 'owner-1', role: 'owner' };
  await approvedSend(person, { actor: human });
  assert.equal(person.events.length, 0, 'only an agent output can earn the agent autonomy');
});

test('a failing evidence store never changes the send', async () => {
  const h = harness({ throwing: true });
  const result = await approvedSend(h);
  assert.equal(result.outcome, 'executed');
  assert.equal(h.events.length, 1);
});

test('only a signed-in person on the dashboard can be the verifier', () => {
  assert.equal(approverUserId('dashboard:owner-1'), 'owner-1');
  for (const value of ['slack:U123', 'dashboard:', 'owner-1', 'agent-team', 'dashboard:bad id', null, undefined, 7]) {
    assert.equal(approverUserId(value), null, String(value));
  }
});

test('team email scopes are non-transfer on the owner progress card; other scopes stay unclassified', () => {
  const scope = { companyId: A, domain: 'finance-admin', action: 'customer_messages.send', risk: 'critical', policyRevision: TEAM_EMAIL_AUTONOMY_POLICY_REVISION };
  assert.equal(isTeamEmailAutonomyScope(scope), true);
  for (const other of [{ ...scope, domain: 'growth' }, { ...scope, action: 'payments.refund' }, { ...scope, policyRevision: 'team-email.v0' }]) {
    assert.equal(isTeamEmailAutonomyScope(other), false);
    assert.equal(projectAutonomyProgress(other, { evidence: [], epoch: null }, new Date()).status, 'unclassified');
  }
  assert.equal(projectAutonomyProgress(scope, { evidence: [], epoch: null }, new Date()).status, 'not_active');
});
