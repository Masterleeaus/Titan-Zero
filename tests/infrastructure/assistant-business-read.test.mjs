import test from 'node:test';
import assert from 'node:assert/strict';
import { businessCountDefinition, readBusinessCount, JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL, QUOTE_FOLLOW_UP_COUNT_TOOL } from '../../server/intelligence/assistant-business-read.ts';
import { answerCustomerRead } from '../../server/intelligence/assistant-customer-read.ts';
import { createToolRegistry } from '../../server/workforce/runtime/tool-registry.ts';

const A = '00000000-0000-4000-8000-000000000001', B = '00000000-0000-4000-8000-000000000002';
const context = { companyId: A, actorId: 'owner-a', purpose: 'assistant', nowMs: 100 };
const membership = (role = 'owner', tenant = A) => ({ rows: [{ tenant, role }] });
test('business role and tenant are verified before canonical query', async () => {
  for (const response of [membership('member'), membership('manager'), membership(null), membership('owner', B), { rows: [] }]) {
    let calls = 0;
    const db = { async query() { calls++; return response; } };
    await assert.rejects(readBusinessCount(db, A, context.actorId, JOB_COUNT_TOOL), /denied/);
    assert.equal(calls, 1);
  }
  let calls = 0;
  const db = { async query(sql, params) {
    calls++;
    if (calls === 1) { assert.match(sql, /business_actor_role/); assert.deepEqual(params, [A, context.actorId]); return membership('admin'); }
    assert.match(sql, /FROM public\.work_orders/); assert.match(sql, /current_setting/); assert.deepEqual(params, [A]); return { rows: [{ tenant: A, count: '7' }] };
  } };
  assert.equal(await readBusinessCount(db, A, context.actorId, JOB_COUNT_TOOL), 7);
  assert.equal(calls, 2);
});
test('overdue count uses canonical service invoice aggregation only', async () => {
  let calls = 0;
  const db = { async query(sql, params) {
    calls++;
    if (calls === 1) return membership();
    assert.match(sql, /FROM public\.service_invoices/); assert.deepEqual(params, [A]);
    return { rows: [{ companyId: A, currency: 'AUD', count: '2', outstandingCents: '10000' }, { companyId: A, currency: 'USD', count: '1', outstandingCents: '2000' }] };
  } };
  assert.equal(await readBusinessCount(db, A, context.actorId, OVERDUE_COUNT_TOOL), 3);
  assert.equal(calls, 2);
});
test('business count handler never accepts actor overrides or agent identity', async () => {
  let calls = 0;
  const definition = businessCountDefinition(JOB_COUNT_TOOL, async () => { calls++; return 7; });
  const signal = new AbortController().signal;
  for (const [params, ctx] of [[{}, { companyId: A, signal }], [{ actorId: 'owner-a' }, { companyId: A, humanActorId: 'owner-a', signal }]]) {
    await assert.rejects(definition.handler(params, ctx), /denied/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await definition.handler({}, { companyId: A, humanActorId: 'owner-a', signal }), { count: 7 });
});
test('registry uses normalized actor, exact aliases, and native policy before dispatch', async () => {
  const seen = [];
  const deny = async () => { throw Error('unexpected approval'); };
  const registry = createToolRegistry({ gate: { gateAction: deny, readApproval: deny, claimApproval: deny }, audit: { record() {} }, redact: v => v, companyPolicy: { deniedTools: [OVERDUE_COUNT_TOOL] } });
  for (const tool of [JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL]) registry.register(businessCountDefinition(tool, async (company, actor, id) => { seen.push([company, actor, id]); return 7; }));
  assert.deepEqual(await answerCustomerRead(registry, context, 'How many jobs do I have?'), { kind: 'answer', text: 'Your company has 7 jobs.', count: 7, source: 'work_orders' });
  assert.deepEqual(seen, [[A, 'owner-a', JOB_COUNT_TOOL]]);
  assert.deepEqual(await answerCustomerRead(registry, context, 'count overdue invoices'), { kind: 'unavailable' });
  assert.deepEqual(await answerCustomerRead(registry, context, 'count jobs and delete them'), { kind: 'unsupported' });
  const result = await registry.invoke({ companyId: A, actor: { kind: 'agent', agentId: 'agent-a', roleId: 'ops', autonomy: 'suggest' }, toolId: JOB_COUNT_TOOL, params: {} });
  assert.notEqual(result.outcome, 'executed');
  assert.equal(seen.length, 1);
});


test('quote follow-up count uses the canonical age, expiry and sent evidence and denies non-admin roles', async () => {
  let calls = 0;
  const db = { async query(sql, params) {
    calls++;
    if (calls === 1) return membership('admin');
    assert.match(sql, /public\.estimates/);
    assert.match(sql, /q\.sent_at IS NOT NULL/);
    assert.match(sql, /make_interval\(days=>3\)/);
    assert.match(sql, /q\.expires_at>now\(\)/);
    assert.deepEqual(params, [A]);
    return { rows: [{ companyId: A, count: '2' }] };
  } };
  assert.equal(await readBusinessCount(db, A, context.actorId, QUOTE_FOLLOW_UP_COUNT_TOOL), 2);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(readBusinessCount({ async query() { calls++; return membership('member'); } }, A, context.actorId, QUOTE_FOLLOW_UP_COUNT_TOOL), /denied/);
  assert.equal(calls, 1);
});

test('known quote follow-up question with no mounted tool is unavailable, not model fallback', async () => {
  const deny = async () => { throw Error('unexpected approval'); };
  const registry = createToolRegistry({ gate: { gateAction: deny, readApproval: deny, claimApproval: deny }, audit: { record() {} }, redact: v => v });
  registry.register(businessCountDefinition(JOB_COUNT_TOOL, async () => 1));
  assert.deepEqual(await answerCustomerRead(registry, context, 'quotes due for follow-up'), { kind: 'unavailable' });
  registry.register(businessCountDefinition(QUOTE_FOLLOW_UP_COUNT_TOOL, async () => 2));
  assert.deepEqual(await answerCustomerRead(registry, context, 'How many quotes are due for follow-up?'), { kind: 'answer', text: 'Your company has 2 quotes due for follow-up.', count: 2, source: 'estimates' });
});
