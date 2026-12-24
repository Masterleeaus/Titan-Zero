import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { readBusinessCount, QUOTE_FOLLOW_UP_COUNT_TOOL } from '../../server/intelligence/assistant-business-read.ts';
import { countOutstandingQuotes } from '../../server/modules/business/quote-outstanding.mjs';
import { ensureQuoteFollowUpReviewTask, QUOTE_FOLLOW_UP_REVIEW_TITLE } from '../../server/modules/business/quote-follow-up-review-task.mjs';
import { ensureOverdueReviewTask } from '../../server/modules/business/overdue-review-task.mjs';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const run = (n) => String(n).repeat(64);

test('quote follow-up review: real estimates count, one receipt-backed task per day, tenant RLS and protected rollback', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase(), admin = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  const legacy = 'smart_task_quote_legacy_' + process.pid + '_' + Date.now().toString(36);
  let legacyCreated = false;
  async function asLegacy(work) {
    await admin.query('SET ROLE ' + legacy);
    try { return await work(); } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.query('RESET ROLE'); }
  }
  try {
    await admin.connect();
    await ensureRestrictedRole(admin);
    await admin.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
     action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
    for (const m of ['0014_workforce_tool_tables', '0017_user_company_memberships', '0041_company_invitations', '0044_clients_properties', '0047_quote_job_foundation', '0048_service_invoices', '0097_service_invoice_payment_reversals', '0049_job_visits', '0050_business_api_authority']) await admin.query(readMigration(m));
    await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');
    await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')", [A, B]);
    await admin.query("INSERT INTO users(id) VALUES('a-owner'),('a-member'),('b-owner')");
    await admin.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-member',$1,'member'),('b-owner',$2,'owner')", [A, B]);
    const scope = (co, fn) => withTenant(pool, co, fn, { appRole: 'desk_app' });
    // The legacy DATABASE_URL role owns staff_tasks and runs the Smart Task effect migrations, as in production.
    await admin.query('CREATE ROLE ' + legacy + ' NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE');
    legacyCreated = true;
    await admin.query('GRANT USAGE,CREATE ON SCHEMA public TO ' + legacy);
    await admin.query('GRANT REFERENCES ON companies,users TO ' + legacy);
    await admin.query('GRANT SELECT,REFERENCES ON visits,work_orders TO ' + legacy);
    await admin.query('GRANT EXECUTE ON FUNCTION public.business_actor_role(uuid,text) TO ' + legacy);
    await admin.query('ALTER TABLE public.staff_tasks OWNER TO ' + legacy);
    const migrate = (name, kind) => asLegacy(() => admin.query(readMigration(name, kind)));
    // The quote effect cannot be registered before the receipt subsystem exists.
    await assert.rejects(migrate('0075_smart_task_quote_review'), /restricted Smart Task boundary/);
    await migrate('0061_smart_task_effect_receipts');
    await migrate('0070_smart_task_record_effects');
    // Before 0075, the restricted role cannot write the quote review task or receipt.
    await assert.rejects(scope(A, (db) => db.query("INSERT INTO staff_tasks(company_id,kind,title) VALUES($1,'staff',$2)", [A, QUOTE_FOLLOW_UP_REVIEW_TITLE])), { code: '42501' });
    await migrate('0075_smart_task_quote_review');
    // Reapplying the full chain in runner order is idempotent and ends with the widened lists.
    await migrate('0061_smart_task_effect_receipts');
    await migrate('0070_smart_task_record_effects');
    await migrate('0075_smart_task_quote_review');

    const clients = {};
    async function quote(co, { sentDaysAgo, status = 'sent', expiresInDays = null, expired = false }) {
      clients[co] ??= (await admin.query("INSERT INTO clients(company_id,name) VALUES($1,'Synthetic') RETURNING id", [co])).rows[0].id;
      const id = (await admin.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency,expires_at) VALUES($1,$2,1000,0,1000,'AUD',CASE WHEN $3::int IS NULL THEN NULL ELSE now()+make_interval(days=>$3::int) END) RETURNING id", [co, clients[co], expiresInDays])).rows[0].id;
      if (status !== 'draft') {
        await admin.query("UPDATE estimates SET status='sent' WHERE id=$1", [id]);
        // Sending stamps sent_at=now() and makes the quote immutable; age the synthetic fixture with triggers bypassed.
        await admin.query("SET session_replication_role=replica");
        await admin.query("UPDATE estimates SET sent_at=now()-make_interval(days=>$2::int),expires_at=CASE WHEN $3 THEN now()-interval '1 day' ELSE expires_at END WHERE id=$1", [id, sentDaysAgo, expired]);
        await admin.query("SET session_replication_role=DEFAULT");
      }
      if (status === 'approved' || status === 'declined') await admin.query('UPDATE estimates SET status=$2 WHERE id=$1', [id, status]);
      return id;
    }
    await quote(A, { sentDaysAgo: 5, expiresInDays: 30 });
    await quote(A, { sentDaysAgo: 4, expiresInDays: 10 });
    await quote(A, { sentDaysAgo: 5 }); // no expiry date: never counted
    await quote(A, { sentDaysAgo: 1, expiresInDays: 30 }); // too recent for a follow-up
    await quote(A, { sentDaysAgo: 6, expiresInDays: 2, expired: true }); // already expired
    await quote(A, { sentDaysAgo: 6, status: 'approved' });
    await quote(A, { sentDaysAgo: 6, status: 'declined' });
    await quote(A, { status: 'draft' });
    await quote(B, { sentDaysAgo: 9, expiresInDays: 30 });
    assert.deepEqual(await scope(A, (db) => countOutstandingQuotes(db, A)), { count: 2 });
    assert.deepEqual(await scope(B, (db) => countOutstandingQuotes(db, B)), { count: 1 });
    assert.equal(await scope(A, db => readBusinessCount(db, A, 'a-owner', QUOTE_FOLLOW_UP_COUNT_TOOL)), 2);
    assert.equal(await scope(B, db => readBusinessCount(db, B, 'b-owner', QUOTE_FOLLOW_UP_COUNT_TOOL)), 1);
    await assert.rejects(scope(A, db => readBusinessCount(db, A, 'a-member', QUOTE_FOLLOW_UP_COUNT_TOOL)), /denied/);
    await assert.rejects(scope(B, db => readBusinessCount(db, A, 'a-owner', QUOTE_FOLLOW_UP_COUNT_TOOL)), /denied/);
    // A read pinned to another company fails closed rather than reading its quotes.
    await assert.rejects(scope(B, (db) => countOutstandingQuotes(db, A)), /tenant scope mismatch/);

    const effect = (co, actor, n, min) => scope(co, (db) => ensureQuoteFollowUpReviewTask(db, co, actor, run(n), min));
    await assert.rejects(effect(A, 'a-member', 1), /authorization denied/);
    await assert.rejects(scope(B, (db) => ensureQuoteFollowUpReviewTask(db, A, 'a-owner', run(1))), /authorization denied/);
    assert.equal((await effect(A, 'a-owner', 1, 3)).status, 'below_threshold');
    await assert.rejects(scope(A, async (db) => {
      assert.equal((await ensureQuoteFollowUpReviewTask(db, A, 'a-owner', run(2))).status, 'created');
      throw Error('synthetic rollback');
    }), /synthetic rollback/);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n, 0);
    const results = await Promise.all([effect(A, 'a-owner', 3), effect(A, 'a-owner', 4)]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['created', 'existing']);
    assert.equal(results[0].staffTaskId, results[1].staffTaskId);
    const task = (await admin.query('SELECT company_id,kind,title,description FROM staff_tasks WHERE id=$1', [results[0].staffTaskId])).rows[0];
    assert.deepEqual(task, { company_id: A, kind: 'staff', title: QUOTE_FOLLOW_UP_REVIEW_TITLE,
      description: 'Follow up quotes sent at least 3 days ago that are still waiting for a customer answer. Count at creation: 2.' });
    // The overdue review keeps its own daily receipt next to the quote review.
    assert.equal((await scope(A, (db) => ensureOverdueReviewTask(db, A, 'a-owner', run(5)))).status, 'no_overdue');
    assert.deepEqual((await scope(B, (db) => db.query('SELECT staff_task_id FROM smart_task_effect_receipts'))).rows, []);
    await assert.rejects(scope(A, (db) => db.query("INSERT INTO staff_tasks(company_id,kind,title) VALUES($1,'staff',$2)", [B, QUOTE_FOLLOW_UP_REVIEW_TITLE])), { code: '42501' });
    await assert.rejects(scope(A, (db) => db.query("INSERT INTO smart_task_effect_receipts(company_id,effect,review_day,staff_task_id,actor_user_id,run_key) VALUES($1,'quote_follow_up_reminder',current_date,$2,'a-owner',$3)", [A, results[0].staffTaskId, run(6)])));
    // The restricted role can neither erase nor rewrite review receipts.
    await assert.rejects(scope(A, (db) => db.query('DELETE FROM smart_task_effect_receipts')), { code: '42501' });
    await assert.rejects(scope(A, (db) => db.query("UPDATE smart_task_effect_receipts SET review_day=review_day-1")), { code: '42501' });
    // Rollback refuses to drop quote review evidence once it exists.
    await assert.rejects(migrate('0075_smart_task_quote_review', 'down'), { code: '42501' });
    await assert.rejects(admin.query(readMigration('0075_smart_task_quote_review', 'down')), { code: '55000' });
    await admin.query('ROLLBACK');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM smart_task_effect_receipts WHERE effect='quote_follow_up_review'")).rows[0].n, 1);
  } finally {
    await pool.end(); await admin.end(); await scratch.drop();
    if (legacyCreated) { const cleanup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL || process.env.TENANT_PG_INTEGRATION_URL }); await cleanup.connect(); try { await cleanup.query('DROP ROLE ' + legacy); } finally { await cleanup.end(); } }
  }
});

test('quote follow-up review migration rolls back cleanly while no quote receipt exists', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase(), admin = new pg.Client({ connectionString: scratch.url });
  try {
    await admin.connect();
    await ensureRestrictedRole(admin);
    await admin.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
     action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
    for (const m of ['0014_workforce_tool_tables', '0017_user_company_memberships', '0041_company_invitations', '0044_clients_properties', '0047_quote_job_foundation', '0049_job_visits', '0050_business_api_authority', '0061_smart_task_effect_receipts', '0070_smart_task_record_effects', '0075_smart_task_quote_review']) await admin.query(readMigration(m));
    await admin.query(readMigration('0075_smart_task_quote_review', 'down'));
    const check = (await admin.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='smart_task_effect_receipts_effect_check'")).rows[0].def;
    assert.match(check, /overdue_invoice_review/);
    assert.doesNotMatch(check, /quote_follow_up_review/);
    const policy = (await admin.query("SELECT pg_get_expr(polqual,polrelid) AS q FROM pg_policy WHERE polname='staff_tasks_overdue_effect_read'")).rows[0].q;
    assert.match(policy, /Completed job missing invoice/);
    assert.doesNotMatch(policy, /Quotes awaiting/);
    await admin.query(readMigration('0075_smart_task_quote_review'));
  } finally {
    await admin.end(); await scratch.drop();
  }
});
