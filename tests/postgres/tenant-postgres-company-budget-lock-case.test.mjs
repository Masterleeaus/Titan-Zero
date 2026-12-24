// A valid UUID can have upper-case hexadecimal text. All commercial operations
// for that UUID must contend on the same PostgreSQL advisory transaction lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createCompanyAiBudgetStore } from '../../server/workforce/runtime/company-ai-budget.ts';
import { createModelBudgetPort } from '../../server/workforce/runtime/model-budget.mjs';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const company = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const upper = company.toUpperCase();
const actor = 'owner-a';
const policy = {
  model: 'approved', inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000,
  maxRunTokens: 100, maxRunMicros: 100, pool: 'assistant', period: 'day',
  maxPeriodTokens: 100, maxPeriodMicros: 100,
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('mixed-case owner usage and cap definer wait behind actual reservation and settlement', { skip: !enabled, timeout: 30000 }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4, application_name: 'budget-lock-case' });
  try {
    await db.connect();
    await ensureRestrictedRole(db);
    await db.query(`CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
      CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
      CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL REFERENCES companies(id),role text NOT NULL,PRIMARY KEY(user_id,company_id));
      CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL,features jsonb);
      CREATE TABLE user_subscriptions(id varchar PRIMARY KEY,user_id varchar,company_id uuid,plan_id varchar,status text,current_period_start timestamp,current_period_end timestamp);
      CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());
      GRANT USAGE ON SCHEMA public TO desk_app;`);
    await db.query("INSERT INTO companies VALUES($1,'A')",[company]);
    await db.query("INSERT INTO users(id) VALUES($1)",[actor]);
    await db.query("INSERT INTO user_company_memberships VALUES($1,$2,'owner')",[actor,company]);
    for (const m of ['0050_business_api_authority','0057_workforce_model_budget','0076_workforce_model_budget_pool','0077_company_ai_monthly_budget']) await db.query(readMigration(m));
    const store = createCompanyAiBudgetStore(pool);
    const cap = (co, expectedRevision, tokens) => store.set(co, actor, { companyMonthlyTokens: tokens, companyMonthlyAudMicros: null, expectedRevision });
    await cap(company, null, 100);
    let hold;
    const port = createModelBudgetPort(company, fn => withTenant(pool, company, async tx => {
      const result = await fn(tx);
      if (hold) { const current=hold; hold=null; current.enter(); await current.release; }
      return result;
    }, { appRole: 'desk_app' }), policy);
    async function assertContention(operation, revision, tokens, expectedAccounted) {
      let enter, release;
      const entered = new Promise(resolve => { enter = resolve; });
      const released = new Promise(resolve => { release = resolve; });
      hold = { enter, release: released };
      const running = operation();
      let reader, writer;
      try {
        await Promise.race([entered, running.then(() => { throw Error('ledger operation did not hold transaction'); })]);
        reader = store.readUsage(upper, actor);
        writer = cap(upper, revision, tokens);
        // Count only this fixture's connections waiting on advisory locks.
        // A source regression lets the uppercase reader return immediately;
        // the cap definer still waits on the lower-case reservation lock.
        let waiting=0;
        for(let i=0;i<100;i++) {
          const row = (await db.query(`SELECT count(*)::int AS n FROM pg_locks l
            JOIN pg_stat_activity a ON a.pid=l.pid
            WHERE l.locktype='advisory' AND NOT l.granted AND a.application_name='budget-lock-case'`)).rows[0];
          waiting=row.n;
          if(waiting===2)break;
          await pause(20);
        }
        assert.equal(waiting, 2, 'uppercase usage reader and cap writer must both wait on the actual ledger transaction');
      } finally {
        release();
        await Promise.allSettled([running,reader,writer]);
      }
      const usage=await reader;
      assert.equal(usage.accountedTokens, String(expectedAccounted));
      assert.equal((await writer).revision, revision+1);
      return running;
    }
    const request = { companyId: company, runId: 'mixed-case', callId: randomUUID(), attempt: 1,
      model: policy.model, maxInputTokens: 20, maxOutputTokens: 10 };
    const reservation = await assertContention(() => port.reserve(request), 1, 90, 30);
    assert.ok(reservation);
    await assertContention(() => reservation.settle({ outcome:'success', usage:{inputTokens:7,outputTokens:3,totalTokens:10} }), 2, 80, 10);
    assert.equal((await store.readUsage(company, actor)).accountedTokens, '10');
    assert.equal((await store.read(company, actor)).revision, 3);
  } finally {
    await pool.end(); await db.end(); await scratch.drop();
  }
});
