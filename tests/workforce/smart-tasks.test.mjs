/**
 * Smart Tasks (#613): schema checks, lifecycle, trigger registry, and the deterministic runner with optional AI steps,
 * approvals, retries, idempotency, time-outs and company isolation. Pure: runs without installed packages.
 * Run: node --test --experimental-transform-types tests/workforce/smart-tasks.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  validateSmartTask, canMoveTask, canMoveRun, moveTask, createTriggerRegistry, firstRunAt, thresholdMet,
  runSmartTask, resumeSmartTask, createMemoryRunClaims, matchesOutput, SMART_TASK_TEMPLATES, instantiateTemplate,
  checkCondition, readPath, SMART_TASK_ACTIONS,
} = await import('../../server/workforce/smart-tasks/index.ts');

// ---------- helpers ----------

const active = (templateId, companyId = 'c1') => ({ ...instantiateTemplate(templateId, { companyId, ownerUserId: 'u1' }), state: 'active' });

function fakeActions(outputs = {}, failures = {}) {
  const calls = [];
  return {
    calls,
    async perform(req) {
      calls.push(req);
      const plan = failures[req.stepId];
      if (plan && plan.left > 0) {
        plan.left -= 1;
        if (plan.throws) throw new Error('boom');
        return { ok: false, error: plan.error ?? 'unavailable', retryable: plan.retryable ?? true };
      }
      return { ok: true, output: outputs[req.stepId] ?? {} };
    },
  };
}

function fakeAi(answer, tokensUsed = 120) {
  const calls = [];
  return { calls, async complete(req) { calls.push(req); return typeof answer === 'function' ? answer(req) : { ok: true, output: answer, tokensUsed }; } };
}

function fakeBudget(limit = 10_000) {
  const state = { reserved: 0, used: 0 };
  return {
    state,
    reserve(_companyId, tokens) { if (state.used + state.reserved + tokens > limit) return false; state.reserved += tokens; return true; },
    settle(_companyId, reserved, used) { state.reserved -= reserved; state.used += used; },
  };
}

function deps(extra = {}) {
  let now = Date.UTC(2026, 11, 14, 0, 0);
  return { actions: fakeActions(), claims: createMemoryRunClaims(), now: () => now, tick: (ms) => { now += ms; }, ...extra };
}

const enquiry = (message, ref = 'msg-1') => ({ kind: 'event', ref, facts: { message: { ref, contactRef: 'contact-7', subject: 'Leaking tap', preview: 'Can someone come Tuesday?', ...message } } });

// ---------- schema ----------

test('every built-in template is a valid Smart Task', () => {
  assert.equal(SMART_TASK_TEMPLATES.length, 8);
  for (const t of SMART_TASK_TEMPLATES) assert.deepEqual(validateSmartTask(t).errors, [], t.id);
});

test('templates use only allowlisted actions, and customer contact always needs approval', () => {
  for (const t of SMART_TASK_TEMPLATES) {
    for (const s of t.steps) if (s.kind === 'action') assert.ok(SMART_TASK_ACTIONS[s.action], `${t.id}: ${s.action}`);
  }
  for (const id of ['messages.send', 'reminders.schedule', 'invoices.prepare']) assert.equal(SMART_TASK_ACTIONS[id].risk, 'approval', id);
  assert.equal(SMART_TASK_ACTIONS['payments.collect'], undefined);
  assert.equal(SMART_TASK_ACTIONS['refunds.issue'], undefined);
});

test('the schema refuses unsafe or unbounded definitions', () => {
  const base = SMART_TASK_TEMPLATES[0];
  const errs = (patch) => validateSmartTask({ ...base, ...patch }).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
  assert.match(errs({ team: 'marketing' }), /team/);
  assert.match(errs({ trigger: { type: 'schedule', every: '5m' } }), /no faster than every 15 minutes/);
  assert.match(errs({ trigger: { type: 'schedule', every: '2h', at: '09:00' } }), /whole days/);
  assert.match(errs({ trigger: { type: 'event', event: 'tweet.posted' } }), /trigger\.event/);
  assert.match(errs({ trigger: { type: 'cron' } }), /trigger\.type/);
  assert.match(errs({ objective: 'Email boss@example.com every day please' }), /address, number, link or key/);
  assert.match(errs({ maxAttempts: 9 }), /maxAttempts/);
  assert.match(errs({ timeoutMs: 10 }), /timeoutMs/);
  assert.match(errs({ price: 10 }), /unknown field "price"/);
  assert.match(errs({ steps: [{ id: 'pay', kind: 'action', action: 'payments.collect' }] }), /not an allowed Smart Task action/);
  assert.match(errs({ steps: [{ id: 'a', kind: 'action', action: 'staff_tasks.create', input: { x: { fact: 'steps.later.value' } } }, { id: 'later', kind: 'action', action: 'reports.daily_metrics' }] }), /does not come earlier/);
  assert.match(errs({ steps: [{ id: 'a', kind: 'action', action: 'staff_tasks.create', input: { company: { fact: 'booking.companyId' } } }] }), /company comes from the session/);
  assert.match(errs({ steps: [{ id: 'a', kind: 'stop_if', when: [], outcome: 'completed' }] }), /1 to 10 conditions/);
  const ai = (id) => ({ id, kind: 'ai', purpose: 'classify', instruction: 'Pick the best category.', inputs: ['message.subject'], output: { c: 'string' }, maxTokens: 100, fallback: 'skip' });
  assert.match(errs({ steps: [ai('a'), ai('b'), ai('c'), ai('d')] }), /at most 3 AI steps/);
  assert.match(errs({ steps: [{ ...ai('a'), maxTokens: 50_000 }] }), /maxTokens/);
  assert.match(errs({ steps: [{ ...ai('a'), output: { c: 'object' } }] }), /string, number, boolean/);
  assert.match(errs({ conditions: [{ field: 'booking.total', op: 'gt', value: 'big' }] }), /needs a number/);
  assert.match(errs({ conditions: [{ field: '__proto__.x', op: 'exists' }] }), /dotted field path/);
});

test('conditions read plain data only and never pass on missing or mistyped values', () => {
  const facts = { booking: { status: 'confirmed', total: 120 } };
  assert.equal(checkCondition(facts, { field: 'booking.status', op: 'eq', value: 'confirmed' }), true);
  assert.equal(checkCondition(facts, { field: 'booking.total', op: 'gte', value: 100 }), true);
  assert.equal(checkCondition(facts, { field: 'booking.status', op: 'gt', value: 1 }), false);
  assert.equal(checkCondition(facts, { field: 'booking.notes', op: 'missing' }), true);
  assert.equal(checkCondition(facts, { field: 'booking.status', op: 'in', value: ['confirmed', 'held'] }), true);
  assert.equal(readPath(facts, 'booking.toString'), undefined);
  assert.equal(readPath(facts, 'constructor'), undefined);
});

test('lifecycle: tasks go draft, active, paused, cancelled; runs end once', () => {
  assert.equal(canMoveTask('draft', 'active'), true);
  assert.equal(canMoveTask('active', 'paused'), true);
  assert.equal(canMoveTask('paused', 'active'), true);
  assert.equal(canMoveTask('cancelled', 'active'), false);
  assert.equal(canMoveTask('draft', 'paused'), false);
  assert.equal(canMoveRun('running', 'awaiting_approval'), true);
  assert.equal(canMoveRun('awaiting_approval', 'running'), true);
  assert.equal(canMoveRun('completed', 'running'), false);
  assert.equal(moveTask({ state: 'draft' }, 'paused').ok, false);
  assert.equal(moveTask({ state: 'draft' }, 'active').task.state, 'active');
});

test('a template copy starts in draft for the session company', () => {
  const t = instantiateTemplate('daily-business-digest', { companyId: 'c9', ownerUserId: 'u9' });
  assert.equal(t.state, 'draft');
  assert.equal(t.companyId, 'c9');
  assert.equal(t.templateId, 'daily-business-digest');
  t.steps.length = 0;
  assert.ok(SMART_TASK_TEMPLATES.find((x) => x.id === 'daily-business-digest').steps.length > 0, 'the copy is independent');
  assert.throws(() => instantiateTemplate('nope', { companyId: 'c', ownerUserId: 'u' }), /no Smart Task template/);
});

// ---------- triggers ----------

test('the registry only returns active tasks of the asking company', () => {
  const reg = createTriggerRegistry();
  reg.put(active('new-enquiry-routing', 'c1'));
  reg.put(active('new-enquiry-routing', 'c2'));
  reg.put({ ...active('booking-confirmation-reminder', 'c1'), state: 'paused' });
  reg.put(active('low-stock-alert', 'c1'));
  assert.deepEqual(reg.forEvent('c1', 'message.received').map((t) => t.companyId), ['c1']);
  assert.deepEqual(reg.forEvent('c1', 'booking.created'), [], 'paused tasks do not fire');
  assert.deepEqual(reg.forMetric('c1', 'stock.on_hand').map((t) => t.id), ['low-stock-alert']);
  assert.deepEqual(reg.forMetric('c3', 'stock.on_hand'), []);
  reg.remove('c1', 'new-enquiry-routing');
  assert.deepEqual(reg.forEvent('c1', 'message.received'), []);
  assert.throws(() => reg.put({ ...active('low-stock-alert'), companyId: '' }), /companyId/);
});

test('schedules start at the company local time, across a daylight saving change', () => {
  const now = Date.UTC(2026, 11, 14, 20, 0); // 07:00 on 15 Dec in Melbourne (UTC+11)
  assert.equal(firstRunAt(now, '1d', '09:00', 660), Date.UTC(2026, 11, 14, 22, 0));
  assert.equal(firstRunAt(now, '1d', '06:00', 660), Date.UTC(2026, 11, 15, 19, 0));
  const winter = Date.UTC(2026, 5, 14, 20, 0); // 06:00 on 15 Jun in Melbourne (UTC+10)
  assert.equal(firstRunAt(winter, '1d', '09:00', 600), Date.UTC(2026, 5, 14, 23, 0));
  assert.equal(firstRunAt(now, '2h', undefined, 660), now + 7_200_000);
  const reg = createTriggerRegistry();
  reg.put(active('daily-business-digest'));
  reg.put(active('new-enquiry-routing'));
  const jobs = reg.scheduled(now, () => 660);
  assert.deepEqual(jobs, [{ companyId: 'c1', taskId: 'daily-business-digest', intervalMs: 86_400_000, firstRunAt: Date.UTC(2026, 11, 14, 20, 0) + 86_400_000 }]);
});

test('thresholds compare a numeric reading only', () => {
  const t = active('low-stock-alert');
  assert.equal(thresholdMet(t, 3), true);
  assert.equal(thresholdMet(t, 5), false);
  assert.equal(thresholdMet(t, '3'), false);
  assert.equal(thresholdMet(t, Number.NaN), false);
});

// ---------- runner: deterministic paths ----------

test('a deterministic task completes with no model call', async () => {
  const d = deps({ actions: fakeActions({ metrics: { jobsCompleted: 4, newEnquiries: 2, invoicesOverdue: 1 } }), ai: fakeAi({}), budget: fakeBudget() });
  const { receipt } = await runSmartTask(active('daily-business-digest'), { kind: 'schedule', ref: '2026-12-15', facts: {} }, d);
  assert.equal(receipt.outcome, 'completed');
  assert.equal(receipt.aiCalls, 0);
  assert.equal(receipt.tokensUsed, 0);
  assert.equal(d.ai.calls.length, 0);
  assert.deepEqual(d.actions.calls.map((c) => c.action), ['reports.daily_metrics', 'notify.managers']);
  assert.deepEqual(d.actions.calls[1].input, { kind: 'daily-digest', jobsCompleted: 4, newEnquiries: 2, invoicesOverdue: 1 });
  assert.ok(d.actions.calls.every((c) => c.companyId === 'c1'));
});

test('a task whose conditions fail is skipped before any step', async () => {
  const d = deps();
  const { receipt } = await runSmartTask(active('booking-confirmation-reminder'), { kind: 'event', ref: 'b1', facts: { booking: { status: 'held', ref: 'b1' } } }, d);
  assert.equal(receipt.outcome, 'skipped');
  assert.equal(d.actions.calls.length, 0);
});

test('stop_if ends the run early', async () => {
  const d = deps({ actions: fakeActions({ overdue: { count: 0 } }) });
  const { receipt } = await runSmartTask(active('overdue-invoice-check'), { kind: 'schedule', ref: 'day-1', facts: {} }, d);
  assert.equal(receipt.outcome, 'completed');
  assert.equal(receipt.reason, 'stopped_at_stop-none');
  assert.deepEqual(d.actions.calls.map((c) => c.action), ['invoices.overdue_summary']);
});

test('quote follow-up stops when nothing is waiting, and otherwise only raises one internal review task', async () => {
  const none = deps({ actions: fakeActions({ outstanding: { count: 0 } }) });
  const r0 = await runSmartTask(active('quote-follow-up'), { kind: 'schedule', ref: 'day-1', facts: {} }, none);
  assert.equal(r0.receipt.outcome, 'completed');
  assert.equal(r0.receipt.reason, 'stopped_at_stop-none');
  assert.deepEqual(none.actions.calls.map((c) => c.action), ['quotes.outstanding_summary']);

  const some = deps({ actions: fakeActions({ outstanding: { count: 3 } }) });
  await runSmartTask(active('quote-follow-up'), { kind: 'schedule', ref: 'day-2', facts: {} }, some);
  assert.deepEqual(some.actions.calls.map((c) => c.action), ['quotes.outstanding_summary', 'staff_tasks.create']);
  assert.deepEqual(some.actions.calls[1].input, { title: 'Quotes awaiting a customer answer', count: 3 });
  assert.ok(some.actions.calls.every((c) => c.companyId === 'c1'));
  assert.ok(!some.actions.calls.some((c) => c.action === 'messages.send'), 'no customer send from this template');
});

test('a replayed trigger is a duplicate and does nothing; a new reference runs', async () => {
  const d = deps({ actions: fakeActions({ overdue: { count: 2 } }) });
  const task = active('overdue-invoice-check');
  assert.equal((await runSmartTask(task, { kind: 'schedule', ref: 'day-1', facts: {} }, d)).receipt.outcome, 'completed');
  assert.equal((await runSmartTask(task, { kind: 'schedule', ref: 'day-1', facts: {} }, d)).receipt.outcome, 'duplicate');
  assert.equal(d.actions.calls.length, 2);
  assert.equal((await runSmartTask(task, { kind: 'schedule', ref: 'day-2', facts: {} }, d)).receipt.outcome, 'completed');
  assert.equal((await runSmartTask({ ...task, version: '1.1.0' }, { kind: 'schedule', ref: 'day-1', facts: {} }, d)).receipt.outcome, 'completed', 'a new version is a new task');
});

test('refuses paused tasks, the wrong trigger and facts that name another company', async () => {
  const d = deps();
  const run = (task, trigger) => runSmartTask(task, trigger, d).then((r) => r.receipt);
  assert.equal((await run({ ...active('overdue-invoice-check'), state: 'paused' }, { kind: 'schedule', ref: 'x', facts: {} })).reason, 'task_not_active');
  assert.equal((await run(active('overdue-invoice-check'), { kind: 'event', ref: 'x', facts: {} })).reason, 'trigger_mismatch');
  assert.equal((await run(active('overdue-invoice-check'), { kind: 'schedule', ref: '', facts: {} })).reason, 'trigger_ref_invalid');
  assert.equal((await run(active('overdue-invoice-check'), { kind: 'schedule', ref: 'y', facts: { companyId: 'c2' } })).reason, 'company_mismatch');
  assert.equal(d.actions.calls.length, 0);
  const manual = await run(active('overdue-invoice-check'), { kind: 'manual', ref: 'by-owner-1', facts: {} });
  assert.equal(manual.outcome, 'completed', 'any task can be started by hand');
});

test('the receipt records outcomes, not the facts or outputs', async () => {
  const d = deps({ actions: fakeActions({ metrics: { jobsCompleted: 4 } }) });
  const { receipt } = await runSmartTask(active('new-enquiry-routing'), enquiry({ category: 'booking', subject: 'Private: my address is 9 Elm St' }), d);
  assert.equal(receipt.outcome, 'completed');
  assert.ok(!JSON.stringify(receipt).includes('Elm St'));
});

// ---------- runner: AI steps ----------

test('#710 question trimming: an AI step gets compacted text and no blank or missing inputs', async () => {
  const d = deps({ ai: fakeAi({ category: 'quote' }), budget: fakeBudget() });
  const r = await runSmartTask(active('new-enquiry-routing'), enquiry({ subject: '  Leaking   tap\n\n\n\nkitchen ', preview: '   ' }, 'msg-trim'), d);
  assert.equal(r.receipt.aiCalls, 1);
  assert.deepEqual(d.ai.calls[0].input, { 'message.subject': 'Leaking tap\n\nkitchen' });
});

test('the AI step is called only when needed, with only its listed inputs', async () => {
  const given = deps({ ai: fakeAi({ category: 'quote' }), budget: fakeBudget() });
  const r1 = await runSmartTask(active('new-enquiry-routing'), enquiry({ category: 'booking' }), given);
  assert.equal(r1.receipt.aiCalls, 0, 'a categorised enquiry needs no model');
  assert.equal(given.actions.calls.at(-1).input.givenCategory, 'booking');

  const needs = deps({ ai: fakeAi({ category: 'quote' }), budget: fakeBudget() });
  const r2 = await runSmartTask(active('new-enquiry-routing'), enquiry({}, 'msg-2'), needs);
  assert.equal(r2.receipt.outcome, 'completed');
  assert.equal(r2.receipt.aiCalls, 1);
  assert.equal(r2.receipt.tokensUsed, 120);
  assert.deepEqual(Object.keys(needs.ai.calls[0].input), ['message.subject', 'message.preview']);
  assert.equal(needs.ai.calls[0].maxTokens, 200);
  assert.equal(needs.actions.calls.at(-1).input.category, 'quote');
  assert.equal(needs.budget.state.used, 120);
  assert.equal(needs.budget.state.reserved, 0);
});

test('a duplicate enquiry stops before the model', async () => {
  const d = deps({ actions: fakeActions({ duplicate: { found: true } }), ai: fakeAi({ category: 'quote' }), budget: fakeBudget() });
  const { receipt } = await runSmartTask(active('new-enquiry-routing'), enquiry({}), d);
  assert.equal(receipt.outcome, 'completed');
  assert.equal(d.ai.calls.length, 0);
});

test('a spent budget means no model call; the task hands the enquiry to a person', async () => {
  const d = deps({ ai: fakeAi({ category: 'quote' }), budget: fakeBudget(100) });
  const { receipt } = await runSmartTask(active('new-enquiry-routing'), enquiry({}), d);
  assert.equal(d.ai.calls.length, 0);
  assert.equal(receipt.reason, 'ai_fallback_classify');
  assert.equal(receipt.escalated, true);
  assert.equal(d.actions.calls.at(-1).action, 'staff_tasks.create');
  assert.equal(d.actions.calls.at(-1).stepId, 'escalation');
  assert.equal(receipt.steps.find((s) => s.stepId === 'classify').error, 'budget_exhausted');
});

test('an answer outside the output schema is refused and falls back', async () => {
  for (const bad of [{ category: 'spam' }, { category: 'quote', extra: 1 }, 'quote', null]) {
    const d = deps({ ai: fakeAi(bad), budget: fakeBudget() });
    const { receipt } = await runSmartTask(active('new-enquiry-routing'), enquiry({}), d);
    assert.equal(receipt.steps.find((s) => s.stepId === 'classify').error, 'ai_output_invalid', JSON.stringify(bad));
    assert.equal(receipt.escalated, true);
  }
  assert.equal(matchesOutput({ n: 2, ok: true }, { n: 'number', ok: 'boolean' }), true);
  assert.equal(matchesOutput({ n: Infinity }, { n: 'number' }), false);
});

test('a skip fallback carries on without the AI output', async () => {
  const task = active('new-enquiry-routing');
  const skipping = { ...task, steps: task.steps.map((s) => (s.kind === 'ai' ? { ...s, fallback: 'skip' } : s)) };
  const d = deps({ ai: fakeAi(() => ({ ok: false, error: 'provider_down' })), budget: fakeBudget() });
  const { receipt } = await runSmartTask(skipping, enquiry({}), d);
  assert.equal(receipt.outcome, 'completed');
  assert.equal(receipt.escalated, false);
  assert.equal(d.actions.calls.at(-1).stepId, 'route');
  assert.equal(d.actions.calls.at(-1).input.category, undefined);
});

// ---------- runner: approvals ----------

test('a customer reminder waits for approval, and only runs once approved', async () => {
  const d = deps();
  const task = active('booking-confirmation-reminder');
  const trigger = { kind: 'event', ref: 'b1', facts: { booking: { status: 'confirmed', ref: 'b1' } } };
  const first = await runSmartTask(task, trigger, d);
  assert.equal(first.receipt.outcome, 'awaiting_approval');
  assert.deepEqual(first.receipt.pending, { stepId: 'reminder', action: 'reminders.schedule', input: { bookingRef: 'b1', template: 'booking-reminder' } });
  assert.equal(d.actions.calls.length, 0, 'nothing is sent before approval');

  const approved = await resumeSmartTask(task, first.paused, { approved: true }, d);
  assert.equal(approved.receipt.outcome, 'completed');
  assert.equal(d.actions.calls.length, 1);
  assert.equal(d.actions.calls[0].approved, true);
  assert.equal(approved.receipt.steps.at(-1).status, 'done');
});

test('a denied approval, or a task switched off while waiting, cancels the run', async () => {
  const task = active('booking-confirmation-reminder');
  const trigger = (ref) => ({ kind: 'event', ref, facts: { booking: { status: 'confirmed', ref } } });
  const d = deps();
  const denied = await resumeSmartTask(task, (await runSmartTask(task, trigger('b1'), d)).paused, { approved: false }, d);
  assert.equal(denied.receipt.outcome, 'cancelled');
  assert.equal(denied.receipt.reason, 'approval_denied');
  assert.equal(denied.receipt.steps.at(-1).status, 'denied');
  const waiting = (await runSmartTask(task, trigger('b2'), d)).paused;
  const revoked = await resumeSmartTask({ ...task, state: 'paused' }, waiting, { approved: true }, d);
  assert.equal(revoked.receipt.reason, 'task_not_active');
  const changed = await resumeSmartTask({ ...task, version: '2.0.0' }, waiting, { approved: true }, d);
  assert.equal(changed.receipt.reason, 'task_changed');
  assert.equal(d.actions.calls.length, 0);
});

// ---------- runner: failures ----------

test('a retryable failure is retried with the same idempotency key, then escalated', async () => {
  const d = deps({ actions: fakeActions({}, { overdue: { left: 5 } }) });
  const { receipt } = await runSmartTask(active('overdue-invoice-check'), { kind: 'schedule', ref: 'day-1', facts: {} }, d);
  assert.equal(receipt.outcome, 'failed');
  assert.equal(receipt.reason, 'action_failed_overdue');
  const tries = d.actions.calls.filter((c) => c.stepId === 'overdue');
  assert.equal(tries.length, 3);
  assert.equal(new Set(tries.map((c) => c.idempotencyKey)).size, 1);
  assert.equal(receipt.escalated, true);
  assert.equal(d.actions.calls.at(-1).action, 'escalations.create');
});

test('a retry that succeeds carries on; a thrown error counts as retryable; a hard failure is not retried', async () => {
  const flaky = deps({ actions: fakeActions({ overdue: { count: 1 } }, { overdue: { left: 1, throws: true } }) });
  const ok = await runSmartTask(active('overdue-invoice-check'), { kind: 'schedule', ref: 'd', facts: {} }, flaky);
  assert.equal(ok.receipt.outcome, 'completed');
  assert.equal(ok.receipt.steps[0].attempts, 2);
  const hard = deps({ actions: fakeActions({}, { overdue: { left: 5, retryable: false, error: 'forbidden' } }) });
  const no = await runSmartTask(active('overdue-invoice-check'), { kind: 'schedule', ref: 'd', facts: {} }, hard);
  assert.equal(hard.actions.calls.filter((c) => c.stepId === 'overdue').length, 1);
  assert.equal(no.receipt.steps[0].error, 'forbidden');
});

test('a run past its time limit stops and escalates', async () => {
  const d = deps();
  const slow = { ...d, actions: { calls: [], async perform(req) { this.calls.push(req); d.tick(11 * 60_000); return { ok: true, output: { count: 3 } }; } } };
  const { receipt } = await runSmartTask(active('overdue-invoice-check'), { kind: 'schedule', ref: 'd', facts: {} }, slow);
  assert.equal(receipt.outcome, 'failed');
  assert.equal(receipt.reason, 'timeout');
  assert.equal(receipt.escalated, true);
});

test('time spent waiting for approval does not count toward the limit', async () => {
  const d = deps();
  const task = active('booking-confirmation-reminder');
  const first = await runSmartTask(task, { kind: 'event', ref: 'b1', facts: { booking: { status: 'confirmed', ref: 'b1' } } }, d);
  d.tick(6 * 3_600_000);
  const later = await resumeSmartTask(task, first.paused, { approved: true }, d);
  assert.equal(later.receipt.outcome, 'completed');
});
