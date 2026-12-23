/**
 * Tests for server/workforce/runtime/startup.ts. Every dependency is passed in, so no database, approval module or
 * admin route module loads. Fixed clock, in-memory store, fake retention store, no real timers (startTimer false).
 * Run: cd /home/claude/desk-review && node --test --experimental-transform-types tests/workforce/startup.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorkforceRuntime, createUnavailableReadStore } from '../../server/workforce/runtime/startup.ts';
import { getActiveWorkforceRuntime, resetCompanySweepsForTests } from '../../server/workforce/runtime/compose.ts';
import { runtimeHealth } from '../../server/workforce/runtime/health.ts';
import { createControlState } from '../../server/workforce/runtime/controls.ts';
import { createMemoryRunStore, createTeam } from '../../server/workforce/runtime/index.ts';
import { NIGHTLY_JOB_ID } from '../../server/workforce/runtime/reconcile-schedule.ts';
import { RETENTION_JOB_ID } from '../../server/workforce/runtime/retention.ts';
import { OVERDUE_SWEEP_JOB_ID, OVERDUE_SWEEP_OWNER, OVERDUE_SWEEP_INTERVAL_MS } from '../../server/workforce/smart-tasks/overdue-sweep.ts';
import { COMPLETION_SWEEP_JOB_ID } from '../../server/workforce/smart-tasks/completion-sweep.ts';
import { StoreUnavailableError } from '../../server/workforce/runtime/store.ts';
import { createMemoryDutyItemClaims } from '../../server/workforce/runtime/duty-item-claims.ts';
import { role as paymentReminder } from '../../server/workforce/catalogue/roles/payment-reminder.ts';

const CO = 'co-1';
const NOW = new Date('2026-11-03T12:00:00.000Z');
const ROLES = new Map([
  ['coordinator', { id: 'coordinator', handoffTo: ['writer'], autonomy: 'auto' }],
  ['writer', { id: 'writer', handoffTo: [], autonomy: 'auto' }],
]);
const roleSource = { getRole: (id) => ROLES.get(id) ?? null };
const CATALOGUE = new Map([['writer', { id: 'writer' }]]);

const approvalService = {
  async gateAction() {
    return { status: 'pending', approval: { id: 'a1' } };
  },
  async getApproval() {
    return null;
  },
  async markExecuted() {
    return null;
  },
};

/** Fake retention store that records every call. */
function fakeRetention() {
  const calls = { list: [], deletes: [], companies: 0 };
  return {
    calls,
    async listRetentionRows(companyId, table) {
      calls.list.push(table);
      return [];
    },
    async deleteRetentionRows(companyId, table, ids) {
      calls.deletes.push({ table, ids });
      return ids.length;
    },
    async listCompanyIds() {
      calls.companies += 1;
      return [CO];
    },
  };
}

function recordingLogger() {
  const lines = [];
  return {
    lines,
    log: (message) => lines.push(`log ${message}`),
    error: (message) => lines.push(`error ${message}`),
  };
}

function baseDeps(overrides = {}) {
  return {
    catalogue: CATALOGUE,
    store: createMemoryRunStore(),
    approvalService,
    controls: { state: () => createControlState() },
    retentionStore: fakeRetention(),
    startTimer: false,
    logger: recordingLogger(),
    now: () => NOW,
    ...overrides,
  };
}

test('startup composes the runtime, registers it for health, and refuses a run because no model is configured', async () => {
  resetCompanySweepsForTests();
  const result = await startWorkforceRuntime(baseDeps());
  assert.ok(result.runtime, 'a runtime is composed');
  assert.equal(result.reason, null);
  assert.equal(getActiveWorkforceRuntime(), result.runtime);
  assert.equal(result.runtime.model, null);

  const refused = await result.runtime.engine.startRun(CO, 'run-1');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'model_not_configured');

  const health = runtimeHealth(getActiveWorkforceRuntime());
  assert.equal(health.status, 'not_ready');
  assert.equal(health.dependencies.model, 'NOT CONFIGURED');
  assert.equal(health.dependencies.identity, 'not_ready', 'no company scope is set for a multi-company process');
  result.stop();
});

// Issue 710, owner decision 16 December 2026: AI for paid-plan businesses only.
test('startup passes model draft settings to the runtime and says AI is for paid-plan businesses only', async () => {
  resetCompanySweepsForTests();
  const logger = recordingLogger();
  const modelDraft = {
    env: {},
    pool: {},
    policy: { model: 'm', inputMicrosPerMillion: 1, outputMicrosPerMillion: 1, maxRunTokens: 1, maxRunMicros: 1, caps:{assistant:{period:'month',maxTokens:1,maxMicros:1},team:{period:'month',maxTokens:1,maxMicros:1}} },
    redact: (_co, text) => text,
    authorize: async () => false,
  };
  const result = await startWorkforceRuntime(baseDeps({ logger, modelDraft }));
  assert.ok(result.runtime);
  assert.ok(logger.lines.includes('log [workforce] AI model settings found: Assistant and Agent Teams AI is for paid-plan businesses only'));
  // The process-wide runtime has no business scope, so it still refuses a model run.
  const refused = await result.runtime.engine.startRun(CO, 'run-1');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'model_not_configured');
  result.stop();
});

test('startup with no model draft settings keeps the model off and says so', async () => {
  resetCompanySweepsForTests();
  for (const modelDraft of [null, undefined]) {
    const logger = recordingLogger();
    const result = await startWorkforceRuntime(baseDeps({ logger, ...(modelDraft === null ? { modelDraft } : {}) }));
    assert.ok(logger.lines.includes('log [workforce] AI model NOT CONFIGURED: model runs cannot start'));
    assert.ok(!logger.lines.some((line) => line.includes('paid-plan')));
    result.stop();
  }
});

test('with no role catalogue loaded, nothing is registered and health reports not ready', async () => {
  resetCompanySweepsForTests();
  const logger = recordingLogger();
  const result = await startWorkforceRuntime(baseDeps({ catalogue: undefined, logger }));
  assert.equal(result.runtime, null);
  assert.equal(result.reason, 'catalogue_unavailable');
  assert.equal(getActiveWorkforceRuntime(), null);
  assert.equal(runtimeHealth(getActiveWorkforceRuntime()).status, 'not_ready');
  assert.ok(logger.lines.some((line) => line.includes('catalogue_unavailable')));
  result.stop();
});

test('a composition failure is logged by its code only, and nothing is registered', async () => {
  resetCompanySweepsForTests();
  const logger = recordingLogger();
  const result = await startWorkforceRuntime(baseDeps({ store: {}, logger }));
  assert.equal(result.runtime, null);
  assert.equal(result.reason, 'config_invalid');
  assert.equal(getActiveWorkforceRuntime(), null);
  assert.ok(logger.lines.some((line) => line.includes('config_invalid')));
  assert.ok(!logger.lines.some((line) => line.includes('run store is missing')), 'the error message is not logged');
  result.stop();
});

test('the nightly retention job is scheduled and, by default, runs as a dry run that deletes nothing', async () => {
  resetCompanySweepsForTests();
  const retention = fakeRetention();
  let clock = NOW;
  const result = await startWorkforceRuntime(baseDeps({ retentionStore: retention, now: () => clock }));
  assert.ok(result.jobs.includes(RETENTION_JOB_ID));
  const [view] = result.scheduler.list('workforce-system').filter((job) => job.id === RETENTION_JOB_ID);
  assert.ok(view, 'the retention job is listed with the scheduler');

  clock = new Date(view.runAt);
  await result.scheduler.tick();
  assert.equal(retention.calls.companies, 1);
  assert.equal(retention.calls.deletes.length, 0, 'dry run: nothing is deleted');
  assert.equal(retention.calls.list.includes('audit'), false, 'audit is never listed');
  result.stop();
});

test('a reconcile function is scheduled, and each completed run is reported to it', async () => {
  resetCompanySweepsForTests();
  const reconcileCalls = [];
  const result = await startWorkforceRuntime(
    baseDeps({ reconcile: (companyId, trigger) => reconcileCalls.push({ companyId, trigger }) }),
  );
  assert.ok(result.jobs.includes(NIGHTLY_JOB_ID));

  const team = createTeam(
    {
      id: 'team-1',
      name: 'Content',
      members: [
        { roleId: 'coordinator', coordinator: true },
        { roleId: 'writer', coordinator: false },
      ],
    },
    roleSource,
  );
  const created = await result.runtime.engine.createRun({ companyId: CO, team, budget: { maxTokens: 100, maxToolCalls: 10 } });
  assert.equal(created.ok, true);
  const running = await result.runtime.store.updateRun(CO, { ...created.run, status: 'running' }, created.run.version);
  const done = await result.runtime.engine.complete(CO, running.id, 'done');
  assert.equal(done.ok, true);

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reconcileCalls, [{ companyId: CO, trigger: 'run' }]);
  result.stop();
});

test('without a reconcile function no reconciliation job is scheduled', async () => {
  resetCompanySweepsForTests();
  const result = await startWorkforceRuntime(baseDeps());
  assert.equal(result.jobs.includes(NIGHTLY_JOB_ID), false);
  result.stop();
});

test('the default read store refuses every read with store_unavailable', async () => {
  const reads = createUnavailableReadStore();
  await assert.rejects(reads.listBookings(CO, { limit: 1 }), StoreUnavailableError);
  await assert.rejects(reads.listInvoices(CO, { limit: 1 }), (err) => err.code === 'store_unavailable');
  await assert.rejects(reads.listPayments(CO, { limit: 1 }), (err) => err.code === 'store_unavailable');
});

test('stop is safe to call twice', async () => {
  resetCompanySweepsForTests();
  const result = await startWorkforceRuntime(baseDeps({ startTimer: true, tickMs: 60_000 }));
  result.stop();
  result.stop();
});

test('startup registers overdue sweep only with explicit trusted configuration and uses existing scheduler', async () => {
  resetCompanySweepsForTests();
  const baseline=await startWorkforceRuntime(baseDeps());
  assert.equal(baseline.jobs.includes(OVERDUE_SWEEP_JOB_ID),false);
  baseline.stop();
  let clock=NOW, enabled=false, pages=0;
  const logger=recordingLogger();
  const overdueSweep={
    companyDb:{async query(sql,values){pages++;assert.match(sql,/FROM public\.companies/);assert.deepEqual(values,[null,64]);return {rows:[],rowCount:0};}},
    pool:{async connect(){assert.fail('empty registry must not open tenant connection');}},
    enabled:()=>enabled,
    authorize:async()=>{assert.fail('no company means no authorization call');},
  };
  const result=await startWorkforceRuntime(baseDeps({overdueSweep,logger,now:()=>clock}));
  assert.ok(result.runtime);
  assert.ok(result.jobs.includes(OVERDUE_SWEEP_JOB_ID));
  assert.equal(result.scheduler.list(OVERDUE_SWEEP_OWNER).filter(job=>job.id===OVERDUE_SWEEP_JOB_ID).length,1);
  await result.scheduler.tick();
  assert.equal(pages,0);
  enabled=true;clock=new Date(clock.getTime()+OVERDUE_SWEEP_INTERVAL_MS);
  await result.scheduler.tick();
  assert.equal(pages,1);
  assert.ok(logger.lines.some(line=>line.includes('"status":"complete"')));
  result.stop();clock=new Date(clock.getTime()+OVERDUE_SWEEP_INTERVAL_MS);
  await result.scheduler.tick();
  assert.equal(pages,1);
  assert.ok(logger.lines.some(line=>line.includes('"status":"disabled"')));
});

test('startup registers the quote follow-up sweep as its own job only with its trusted configuration', async () => {
  resetCompanySweepsForTests();
  const logger=recordingLogger();
  const quoteSweep={
    companyDb:{async query(){return {rows:[],rowCount:0};}},
    pool:{async connect(){assert.fail('empty registry must not open tenant connection');}},
    enabled:()=>true,authorize:async()=>true,
  };
  const none=await startWorkforceRuntime(baseDeps({logger}));
  assert.equal(none.jobs.includes('smart-task-quote-sweep'),false);
  none.stop();
  const result=await startWorkforceRuntime(baseDeps({quoteSweep,logger}));
  assert.ok(result.jobs.includes('smart-task-quote-sweep'));
  assert.equal(result.jobs.includes(OVERDUE_SWEEP_JOB_ID),false);
  assert.equal(result.scheduler.list(OVERDUE_SWEEP_OWNER).filter(job=>job.id==='smart-task-quote-sweep').length,1);
  result.stop();
  const bad=await startWorkforceRuntime(baseDeps({quoteSweep:{enabled:()=>true},logger}));
  assert.equal(bad.jobs.includes('smart-task-quote-sweep'),false);
  assert.ok(logger.lines.includes('error [workforce] quote_sweep_not_configured'));
  bad.stop();
});

test('startup refuses malformed sweep configuration without disabling reactive runtime', async()=>{
  resetCompanySweepsForTests();
  const logger=recordingLogger();
  const result=await startWorkforceRuntime(baseDeps({overdueSweep:{enabled:()=>true},logger}));
  assert.ok(result.runtime);
  assert.equal(result.jobs.includes(OVERDUE_SWEEP_JOB_ID),false);
  assert.ok(logger.lines.includes('error [workforce] overdue_sweep_not_configured'));
  result.stop();
});

test('failed runtime composition never registers overdue sweep',async()=>{
  resetCompanySweepsForTests();
  const result=await startWorkforceRuntime(baseDeps({
    store:{},
    overdueSweep:{
      companyDb:{async query(){assert.fail('unexpected registry read');}},
      pool:{async connect(){assert.fail('unexpected tenant connection');}},
      enabled:()=>true,authorize:async()=>true,
    },
  }));
  assert.equal(result.runtime,null);
  assert.equal(result.jobs.includes(OVERDUE_SWEEP_JOB_ID),false);
  result.stop();
});

test('actual startup registers completion sweep only with explicit valid rollout and usable pool; stopped scheduler cannot acquire tenant work',async()=>{
 resetCompanySweepsForTests();
 const A='11111111-1111-4111-8111-111111111111';
 const env={SMART_TASK_COMPLETION_ENABLED:'true',SMART_TASK_COMPLETION_COMPANY_IDS:A};
 let opened=0,clock=NOW;
 const overdueSweep={companyDb:{async query(){assert.fail('overdue sweep disabled');}},pool:{async connect(){opened++;throw Error('synthetic unavailable pool');}},enabled:()=>false,authorize:async()=>false};
 for(const [overrides,expected] of [
  [{env:{},overdueSweep},false],
  [{env:{...env,SMART_TASK_COMPLETION_COMPANY_IDS:'invalid'},overdueSweep},false],
  [{env,overdueSweep:{...overdueSweep,pool:{}}},false],
  [{env},false],
  [{env,overdueSweep,store:{}},false],
  [{env,overdueSweep},true],
 ]){
  const result=await startWorkforceRuntime(baseDeps({...overrides,now:()=>clock}));
  assert.equal(result.jobs.includes(COMPLETION_SWEEP_JOB_ID),expected);
  assert.equal(result.scheduler.list('workforce-system').filter(j=>j.id===COMPLETION_SWEEP_JOB_ID).length,expected?1:0);
  if(expected){
   await result.scheduler.tick();assert.equal(opened,1);
   result.stop();clock=new Date(clock.getTime()+15*60_000);
   await result.scheduler.tick();assert.equal(opened,1);
  }
  result.stop();
 }
});

// Issue 710: a set reasoning effort is named at startup, because the provider only checks it when called.
test('startup names a configured reasoning effort and leaves the line unchanged when unset', async () => {
  resetCompanySweepsForTests();
  const logger = recordingLogger();
  const modelDraft = {
    env: { WORKFORCE_MODEL_REASONING_EFFORT: 'Low' },
    pool: {},
    policy: { model: 'm', inputMicrosPerMillion: 1, outputMicrosPerMillion: 1, maxRunTokens: 1, maxRunMicros: 1, caps:{assistant:{period:'month',maxTokens:1,maxMicros:1},team:{period:'month',maxTokens:1,maxMicros:1}} },
    redact: (_co, text) => text,
    authorize: async () => false,
  };
  const result = await startWorkforceRuntime(baseDeps({ logger, modelDraft }));
  assert.ok(result.runtime);
  assert.ok(logger.lines.includes('log [workforce] AI model settings found: Assistant and Agent Teams AI is for paid-plan businesses only; reasoning effort low (if every AI call fails as unavailable, check that this model accepts it)'));
  result.stop();
});

test('startup passes explicit duty claims through runtime recreation and refuses unavailable claims', async () => {
  const company = '11111111-1111-4111-8111-111111111111';
  const clientId = '22222222-2222-4222-8222-222222222222';
  const sharedClaims = createMemoryDutyItemClaims();
  const date = new Date('2026-12-18T00:00:00.000Z');
  let approvals = 0;
  let reads = 0;
  const pending = new Map();
  const overrides = {
    catalogue: new Map([[paymentReminder.id, paymentReminder]]),
    now: () => date,
    readStore: {
      ...createUnavailableReadStore(),
      async listInvoices(tenant) {
        assert.equal(tenant, company);
        reads += 1;
        return [{
          companyId: company, id: 'invoice-test', invoiceNumber: 'INV-1', clientId,
          customerName: 'Synthetic', status: 'partial', total: '250.00', outstanding: '200.00',
          currency: 'AUD', issuedAt: '2026-11-01T00:00:00.000Z',
          dueAt: '2026-12-01T00:00:00.000Z', paidAt: null,
        }];
      },
    },
    approvalService: {
      ...approvalService,
      async gateAction(req) {
        approvals += 1;
        const id = 'approval-' + approvals;
        // A pending owner approval, as the approval service records it, so the duty waits on it.
        pending.set(id, {id, action: req.action, params: req.params, paramsSha256: req.context.paramsSha256,
          teamId: req.context.teamId ?? null, status: 'pending', decidedBy: null, executedAt: null, teamApproved: false});
        return {status: 'pending', approval: {id}};
      },
      async getApproval(_company, id) { return pending.get(id) ?? null; },
    },
  };
  const resolve = async () => ({agentId:'reminders',leadId:'finance-lead',autonomy:'auto'});
  const run = (startup) => startup.runtime.runTeamDuty(company, 'overdue-reminders', {}, async () => true, resolve);
  resetCompanySweepsForTests();
  const first = await startWorkforceRuntime(baseDeps({...overrides, dutyClaims: sharedClaims}));
  try {
    assert.ok(first.runtime);
    assert.equal((await run(first))?.status, 'awaiting_approval');
    assert.equal(approvals, 1);
  } finally { first.stop(); }
  resetCompanySweepsForTests();
  const second = await startWorkforceRuntime(baseDeps({...overrides, dutyClaims: sharedClaims}));
  try {
    assert.ok(second.runtime);
    const result = await run(second);
    assert.equal(result?.status, 'completed');
    assert.deepEqual(result?.drafts, []);
    assert.equal(approvals, 1, 'the recreated runtime must not ask for the same draft again');
  } finally { second.stop(); }
  resetCompanySweepsForTests();
  const unavailable = await startWorkforceRuntime(baseDeps({
    ...overrides,
    dutyClaims: {
      async recent() { throw new Error('synthetic claim store outage'); },
      async claim() { assert.fail('claim cannot follow failed recent lookup'); },
    },
  }));
  try {
    assert.ok(unavailable.runtime);
    assert.equal(await run(unavailable), null);
    assert.equal(approvals, 1, 'claim store failure cannot stage an approval');
    assert.equal(reads, 3);
  } finally { unavailable.stop(); }
});

// Issue 489: approved team emails are sent only when an operator turns them on.
test('startup reports whether approved team emails are sent', async () => {
  resetCompanySweepsForTests();
  const off = recordingLogger();
  const first = await startWorkforceRuntime(baseDeps({ logger: off }));
  assert.ok(off.lines.includes('log [workforce] Agent Team customer email OFF: approved messages are not sent (set WORKFORCE_CUSTOMER_EMAIL=on to send)'));
  first.stop();

  resetCompanySweepsForTests();
  const on = recordingLogger();
  const customerEmail = async () => ({ status: 'sent', sent: true, channel: 'email', messageId: 'm-1' });
  const second = await startWorkforceRuntime(baseDeps({ logger: on, customerEmail }));
  assert.ok(on.lines.includes('log [workforce] Agent Team customer email ON: approved messages are sent once, with a durable send record'));
  assert.ok(second.runtime.registry.has('customer_messages.send'));
  second.stop();
});

test('Team morning brief mounts on same scheduler only with trusted binding; disabled and stop never enumerate companies',async()=>{
 resetCompanySweepsForTests();let clock=NOW,enabled=false,pages=0;
 const binding={companyDb:{async query(){pages++;return {rows:[],rowCount:0};}},pool:{async connect(){assert.fail('empty company page cannot open tenant');}},enabled:()=>enabled,listAgents:async()=>[]};
 const baseline=await startWorkforceRuntime(baseDeps());assert.equal(baseline.jobs.includes('team-morning-brief-sweep'),false);baseline.stop();
 const result=await startWorkforceRuntime(baseDeps({teamMorningBrief:binding,now:()=>clock}));assert.ok(result.jobs.includes('team-morning-brief-sweep'));
 await result.scheduler.tick();assert.equal(pages,0);
 enabled=true;clock=new Date(clock.getTime()+60_000);await result.scheduler.tick();assert.equal(pages,1);
 result.stop();clock=new Date(clock.getTime()+60_000);await result.scheduler.tick();assert.equal(pages,1);
});
