/**
 * Tests for server/workforce/runtime/scheduler.ts. Injected clock only, no real timers, no network, no database.
 * Run: node --test --experimental-transform-types tests/workforce/scheduler.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from '../../server/workforce/runtime/scheduler.ts';

const RETRY = { baseMs: 10, maxMs: 40, maxAttempts: 3 };

function clock(start = 0) {
  const c = { t: start };
  c.now = () => c.t;
  return c;
}

function job(overrides = {}) {
  return {
    id: 'job-1',
    companyId: 'co-a',
    agentId: 'agent-1',
    runAt: 1000,
    kind: 'once',
    workKind: 'scheduled',
    work: () => {},
    ...overrides,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test('createScheduler rejects an invalid retry policy', () => {
  const c = clock();
  assert.throws(() => createScheduler({ now: c.now, retry: { baseMs: 0, maxMs: 40, maxAttempts: 3 } }), TypeError);
  assert.throws(() => createScheduler({ now: c.now, retry: { baseMs: 50, maxMs: 40, maxAttempts: 3 } }), TypeError);
  assert.throws(() => createScheduler({ now: c.now, retry: { baseMs: 10, maxMs: 40, maxAttempts: 0 } }), TypeError);
});

test('schedule rejects a recurring job without intervalMs and a duplicate id in the same company', () => {
  const c = clock();
  const s = createScheduler({ now: c.now, retry: RETRY });
  assert.throws(() => s.schedule(job({ kind: 'recurring' })), TypeError);
  assert.throws(() => s.schedule(job({ workKind: 'forecast' })), TypeError);
  s.schedule(job());
  assert.throws(() => s.schedule(job()), /already scheduled/);
});

test('nothing runs before runAt', async () => {
  const c = clock();
  const s = createScheduler({ now: c.now, retry: RETRY });
  let calls = 0;
  s.schedule(job({ runAt: 1000, work: () => calls++ }));

  c.t = 999;
  assert.equal((await s.tick()).attempts, 0);
  assert.equal(calls, 0);
  assert.equal(s.list('co-a').length, 1);

  c.t = 1000;
  await s.tick();
  assert.equal(calls, 1);
});

test('a due once job runs once and is removed', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let calls = 0;
  s.schedule(job({ work: () => calls++ }));

  await s.tick();
  await s.tick();
  assert.equal(calls, 1);
  assert.deepEqual(s.list('co-a'), []);
  assert.equal(s.attempts('co-a').length, 1);
  assert.equal(s.attempts('co-a')[0].ok, true);
});

test('due jobs run in runAt order, one at a time, and the context carries the attempt number', async () => {
  const c = clock(5000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  const order = [];
  let active = 0;
  let maxActive = 0;
  const make = (id, runAt) =>
    job({
      id,
      runAt,
      work: async (ctx) => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push([ctx.jobId, ctx.attempt]);
        await Promise.resolve();
        active--;
      },
    });
  s.schedule(make('late', 3000));
  s.schedule(make('early', 1000));
  s.schedule(make('mid', 2000));

  const result = await s.tick();
  assert.equal(result.attempts, 3);
  assert.deepEqual(order, [
    ['early', 1],
    ['mid', 1],
    ['late', 1],
  ]);
  assert.equal(maxActive, 1);
});

test('a recurring job reschedules at runAt plus intervalMs and does not run early', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let calls = 0;
  s.schedule(job({ kind: 'recurring', intervalMs: 100, runAt: 1000, work: () => calls++ }));

  await s.tick();
  assert.equal(calls, 1);
  assert.equal(s.list('co-a')[0].runAt, 1100);

  c.t = 1050;
  await s.tick();
  assert.equal(calls, 1);

  c.t = 1100;
  await s.tick();
  assert.equal(calls, 2);
  assert.equal(s.list('co-a')[0].runAt, 1200);
});

test('a failing job retries with capped exponential backoff, then is dead-lettered after max attempts', async () => {
  const c = clock(0);
  const s = createScheduler({ now: c.now, retry: RETRY });
  const seen = [];
  s.schedule(
    job({
      runAt: 0,
      workKind: 'retryable',
      work: (ctx) => {
        seen.push(ctx.attempt);
        throw new Error('boom');
      },
    }),
  );

  // Retries after failure n wait baseMs * 2^(n-1), capped at maxMs: 10, 20, 40. The fourth failure has no retry.
  await s.tick();
  assert.equal(s.list('co-a')[0].runAt, 10);
  assert.equal(s.list('co-a')[0].failures, 1);

  c.t = 9;
  assert.equal((await s.tick()).attempts, 0);

  c.t = 10;
  await s.tick();
  assert.equal(s.list('co-a')[0].runAt, 30);

  c.t = 30;
  await s.tick();
  assert.equal(s.list('co-a')[0].runAt, 70);

  c.t = 70;
  await s.tick();
  assert.deepEqual(seen, [1, 2, 3, 4]);
  assert.deepEqual(s.list('co-a'), []);

  assert.deepEqual(s.deadLetters('co-a'), [
    {
      companyId: 'co-a',
      jobId: 'job-1',
      agentId: 'agent-1',
      workKind: 'retryable',
      kind: 'once',
      attempts: 4,
      error: 'boom',
      deadAt: 70,
    },
  ]);

  const log = s.attempts('co-a');
  assert.equal(log.length, 4);
  assert.ok(log.every((r) => r.ok === false && r.error === 'boom'));
  assert.deepEqual(
    log.map((r) => r.attempt),
    [1, 2, 3, 4],
  );
});

test('a retry that would pass the job deadline dead-letters the job', async () => {
  const c = clock(0);
  const s = createScheduler({ now: c.now, retry: RETRY });
  s.schedule(
    job({
      runAt: 0,
      deadlineAt: 15,
      work: () => {
        throw new Error('late');
      },
    }),
  );
  await s.tick(); // first retry at 10, which is before the deadline
  assert.equal(s.deadLetters('co-a').length, 0);
  c.t = 10;
  await s.tick(); // next retry would start at 30, after the deadline of 15
  assert.equal(s.deadLetters('co-a').length, 1);
  assert.equal(s.deadLetters('co-a')[0].attempts, 2);
});

test('a recurring job that recovers after a retry keeps its original slot cadence', async () => {
  const c = clock(0);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let fail = true;
  let calls = 0;
  s.schedule(
    job({
      kind: 'recurring',
      intervalMs: 100,
      runAt: 0,
      work: () => {
        calls++;
        if (fail) throw new Error('transient');
      },
    }),
  );
  await s.tick(); // fails, retry at 10
  fail = false;
  c.t = 10;
  await s.tick(); // succeeds; next slot is 0 + 100, not 10 + 100
  assert.equal(calls, 2);
  assert.equal(s.list('co-a')[0].runAt, 100);
  assert.equal(s.list('co-a')[0].failures, 0);
});

test('jobs are isolated by company: one company cannot list or read another company jobs', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let aRuns = 0;
  let bRuns = 0;
  s.schedule(job({ companyId: 'co-a', id: 'shared', work: () => aRuns++ }));
  s.schedule(job({ companyId: 'co-b', id: 'shared', work: () => bRuns++ }));
  s.schedule(
    job({
      companyId: 'co-b',
      id: 'bad',
      work: () => {
        throw new Error('b only');
      },
    }),
  );

  assert.deepEqual(
    s.list('co-a').map((j) => j.id),
    ['shared'],
  );
  assert.deepEqual(
    s.list('co-b').map((j) => j.id),
    ['shared', 'bad'],
  );
  assert.deepEqual(s.list('co-c'), []);

  await s.tick();
  assert.equal(aRuns, 1);
  assert.equal(bRuns, 1);
  assert.equal(s.deadLetters('co-a').length, 0);
  assert.equal(s.attempts('co-a').length, 1);
  assert.equal(s.attempts('co-a').every((r) => r.companyId === 'co-a'), true);
  assert.equal(s.deadLetters('co-b').length, 0); // 'bad' has one retry pending, not dead-lettered yet
  assert.deepEqual(s.list('co-a').map((j) => j.id), []);
});

test('a re-entrant tick does not double-run a job that is still running', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  const gate = deferred();
  let calls = 0;
  s.schedule(
    job({
      work: async () => {
        calls++;
        await gate.promise;
      },
    }),
  );

  const first = s.tick();
  const second = s.tick(); // called while the first tick is still running the job
  assert.equal((await second).attempts, 0);
  assert.equal(calls, 1);

  gate.resolve();
  assert.equal((await first).attempts, 1);
  assert.equal(calls, 1);

  // After the tick finishes, a new tick works normally: the once job is gone, so nothing runs.
  assert.equal((await s.tick()).attempts, 0);
  assert.equal(calls, 1);
});

test('a job scheduled from inside running work waits for the next tick', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let childRuns = 0;
  s.schedule(
    job({
      id: 'parent',
      work: () => {
        s.schedule(job({ id: 'child', runAt: 1000, work: () => childRuns++ }));
      },
    }),
  );
  await s.tick();
  assert.equal(childRuns, 0);
  await s.tick();
  assert.equal(childRuns, 1);
});

test('scheduled occurrence identity survives retry, worker reassignment and scheduler reconstruction', async () => {
  const c = clock(1000);
  const first = createScheduler({ now: c.now, retry: RETRY });
  const seen = [];
  first.schedule(job({ kind: 'recurring', intervalMs: 100, work: ctx => {
    seen.push(ctx);
    if (ctx.attempt === 1 && ctx.slotAt === 1000) throw new Error('retry');
  } }));
  await first.tick();
  c.t = 1010;
  await first.tick();
  c.t = 1100;
  await first.tick();
  assert.deepEqual(seen.map(ctx => [ctx.slotAt, ctx.attempt]), [[1000,1],[1000,2],[1100,1]]);
  assert.match(seen[0].occurrenceKey, /^[0-9a-f]{64}$/);
  assert.equal(seen[0].occurrenceKey, seen[1].occurrenceKey);
  assert.notEqual(seen[1].occurrenceKey, seen[2].occurrenceKey);

  const reconstructed = createScheduler({ now: c.now, retry: RETRY });
  const replayed = [];
  for (const spec of [job({agentId:'replacement'}), job({companyId:'co-b'}), job({id:'different'})]) {
    reconstructed.schedule({...spec, work: ctx => replayed.push(ctx)});
  }
  await reconstructed.tick();
  assert.equal(replayed[0].occurrenceKey, seen[0].occurrenceKey);
  assert.notEqual(replayed[1].occurrenceKey, seen[0].occurrenceKey);
  assert.notEqual(replayed[2].occurrenceKey, seen[0].occurrenceKey);
});

test('late initial dispatch and delayed retry are dead-lettered without calling the worker', async () => {
  const c = clock(0);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let calls = 0;
  s.schedule(job({id:'retry',runAt:0,deadlineAt:15,work:()=>{calls++;throw new Error('retry');}}));
  s.schedule(job({id:'initial',runAt:11,deadlineAt:15,work:()=>calls++}));
  await s.tick();
  assert.equal(calls,1);
  c.t=16;
  await s.tick();
  assert.equal(calls,1);
  assert.deepEqual(s.list('co-a'),[]);
  assert.deepEqual(s.deadLetters('co-a').map(x=>[x.jobId,x.error]),[
    ['retry','job deadline elapsed before dispatch'],['initial','job deadline elapsed before dispatch'],
  ]);
});

test('work is still allowed at the exact deadline', async () => {
  const c=clock(1000);
  const s=createScheduler({now:c.now,retry:RETRY});
  let calls=0;
  s.schedule(job({deadlineAt:1000,work:()=>calls++}));
  await s.tick();
  assert.equal(calls,1);
  assert.equal(s.deadLetters('co-a').length,0);
});

test('recurrence calculation that crosses the deadline cannot dispatch a worker', async () => {
  const c = clock(1000);
  const s = createScheduler({now:c.now,retry:RETRY});
  let calls=0;
  s.schedule(job({kind:'recurring',deadlineAt:1005,nextSlotAt:slot=>{
    c.t=1006;
    return slot+100;
  },work:()=>calls++}));
  await s.tick();
  assert.equal(calls,0);
  assert.equal(s.deadLetters('co-a')[0].error,'job deadline elapsed before dispatch');
  assert.deepEqual(s.list('co-a'),[]);
});

test('absolute recurring deadline admits the boundary and stops scheduling beyond it', async () => {
  const c=clock(1000);
  const s=createScheduler({now:c.now,retry:RETRY});
  const slots=[];
  s.schedule(job({kind:'recurring',intervalMs:100,deadlineAt:1100,work:ctx=>slots.push(ctx.slotAt)}));
  await s.tick();
  assert.equal(s.list('co-a')[0].runAt,1100);
  c.t=1100;
  await s.tick();
  c.t=1200;
  await s.tick();
  assert.deepEqual(slots,[1000,1100]);
  assert.deepEqual(s.list('co-a'),[]);
  assert.deepEqual(s.deadLetters('co-a'),[]);
});

test('nonfinite dispatch clock refuses work without a retry', async () => {
  const c=clock(1000);
  const s=createScheduler({now:c.now,retry:RETRY});
  let calls=0;
  s.schedule(job({kind:'recurring',nextSlotAt:slot=>{c.t=NaN;return slot+100;},work:()=>calls++}));
  await s.tick();
  assert.equal(calls,0);
  assert.equal(s.deadLetters('co-a')[0].error,'invalid dispatch clock');
  assert.deepEqual(s.list('co-a'),[]);
});

test('bounded tick preserves due work and rotates companies under sustained overload', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY, maxAttemptsPerTick: 2, maxAttemptsPerCompanyPerTick: 1 });
  const seen = [];
  for (const companyId of ['co-a', 'co-b', 'co-c']) {
    for (const id of ['first', 'second']) {
      s.schedule(job({ companyId, id, work: ctx => seen.push(ctx.companyId + ':' + ctx.jobId) }));
    }
  }
  assert.equal((await s.tick()).attempts, 2);
  assert.deepEqual(seen, ['co-a:first', 'co-b:first']);
  assert.equal(s.list('co-c').length, 2);
  assert.equal((await s.tick()).attempts, 2);
  assert.deepEqual(seen.slice(2), ['co-c:first', 'co-a:second']);
  assert.equal((await s.tick()).attempts, 2);
  assert.equal(new Set(seen).size, 6);
  assert.equal((await s.tick()).attempts, 0);
});

test('synchronous worker reentry cannot dispatch the same occurrence again', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY });
  let calls = 0;
  let nested;
  s.schedule(job({ work: () => { calls++; if (calls === 1) nested = s.tick(); } }));
  assert.equal((await s.tick()).attempts, 1);
  assert.equal((await nested).attempts, 0);
  assert.equal(calls, 1);
});

test('backpressure never changes the original recurring slot or deadline', async () => {
  const c = clock(1000);
  const s = createScheduler({ now: c.now, retry: RETRY, maxAttemptsPerTick: 1, maxAttemptsPerCompanyPerTick: 1 });
  const slots = [];
  s.schedule(job({id:'first'}));
  s.schedule(job({id:'recurring',kind:'recurring',intervalMs:100,work:ctx=>slots.push(ctx.slotAt)}));
  s.schedule(job({id:'expires',deadlineAt:1000,work:()=>assert.fail('expired work dispatched')}));
  await s.tick();
  c.t = 1001;
  await s.tick();
  assert.deepEqual(slots,[1000]);
  assert.equal(s.list('co-a').find(x=>x.id==='recurring').runAt,1100);
  await s.tick();
  assert.equal(s.deadLetters('co-a')[0].jobId,'expires');
});

test('dispatch limits reject invalid values', () => {
  for (const value of [0,-1,0.5,NaN,Infinity]) {
    assert.throws(()=>createScheduler({now:()=>0,retry:RETRY,maxAttemptsPerTick:value}),TypeError);
    assert.throws(()=>createScheduler({now:()=>0,retry:RETRY,maxAttemptsPerCompanyPerTick:value}),TypeError);
  }
});


test('backward clock correction between workers defers a selected job until its due time', async () => {
  const c = clock(2000);
  const s = createScheduler({now:c.now,retry:RETRY});
  const calls = [];
  s.schedule(job({id:'first',runAt:1000,work:()=>{calls.push('first');c.t=1500;}}));
  s.schedule(job({id:'second',runAt:2000,work:()=>calls.push('second')}));
  assert.equal((await s.tick()).attempts,1);
  assert.deepEqual(calls,['first']);
  assert.equal(s.list('co-a')[0].runAt,2000);
  assert.equal(s.list('co-a')[0].failures,0);
  assert.equal(s.attempts('co-a').length,1);
  c.t=2000;
  assert.equal((await s.tick()).attempts,1);
  assert.deepEqual(calls,['first','second']);
});

test('clock correction during recurrence calculation preserves the pending occurrence', async () => {
  const c = clock(1000);
  const s = createScheduler({now:c.now,retry:RETRY});
  let rewind=true;
  const slots=[];
  s.schedule(job({kind:'recurring',nextSlotAt:slot=>{
    if(rewind){rewind=false;c.t=999;}
    return slot+100;
  },work:ctx=>slots.push(ctx.slotAt)}));
  assert.equal((await s.tick()).attempts,0);
  assert.deepEqual(slots,[]);
  assert.equal(s.list('co-a')[0].runAt,1000);
  assert.deepEqual(s.attempts('co-a'),[]);
  assert.deepEqual(s.deadLetters('co-a'),[]);
  c.t=1000;
  assert.equal((await s.tick()).attempts,1);
  assert.deepEqual(slots,[1000]);
  assert.equal(s.list('co-a')[0].runAt,1100);
});

test('clock correction defers a retry without consuming attempts or changing occurrence identity', async () => {
  const c = clock(1000);
  const s = createScheduler({now:c.now,retry:RETRY});
  const seen=[];
  let rewind=false;
  s.schedule(job({kind:'recurring',nextSlotAt:slot=>{
    if(rewind){rewind=false;c.t=1009;}
    return slot+100;
  },work:ctx=>{seen.push(ctx);if(seen.length===1)throw new Error('retry');}}));
  assert.equal((await s.tick()).attempts,1);
  const retryAt=s.list('co-a')[0].runAt;
  assert.equal(retryAt,1010);
  c.t=retryAt;
  rewind=true;
  assert.equal((await s.tick()).attempts,0);
  assert.equal(s.list('co-a')[0].failures,1);
  assert.equal(s.list('co-a')[0].runAt,retryAt);
  assert.equal(s.attempts('co-a').length,1);
  c.t=retryAt;
  assert.equal((await s.tick()).attempts,1);
  assert.equal(seen[1].attempt,2);
  assert.equal(seen[1].slotAt,seen[0].slotAt);
  assert.equal(seen[1].occurrenceKey,seen[0].occurrenceKey);
  assert.equal(s.list('co-a')[0].runAt,1100);
});
