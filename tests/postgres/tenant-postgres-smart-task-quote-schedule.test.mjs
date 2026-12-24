import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { registerOverdueSettingsRoutes } from '../../server/routes/core/overdue-settings-routes.ts';
import { createOverdueRollout } from '../../server/workforce/smart-tasks/overdue-rollout.ts';
import { createOverdueSettings } from '../../server/workforce/smart-tasks/overdue-settings.ts';
import { QUOTE_REVIEW_SPEC } from '../../server/workforce/smart-tasks/review-task-spec.ts';
import { tickTenantOverdueSchedule } from '../../server/workforce/smart-tasks/tenant-overdue-schedule.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const activate = (expectedRevision) => ({ action: 'activate', expectedRevision, confirmed: true });
const DAY = 86_400_000;

test('quote follow-up: owner activates it in settings, the shared calendar tick raises one review task, overdue stays separate', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase(), admin = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  const legacy = 'smart_task_quote_sched_' + process.pid + '_' + Date.now().toString(36);
  let legacyCreated = false, server;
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
    for (const m of ['0058_smart_task_definitions', '0059_smart_task_run_claims', '0060_smart_task_calendar_cursors']) await admin.query(readMigration(m));
    // The legacy role owns staff_tasks and runs the receipt and quote effect migrations, as in production.
    await admin.query('CREATE ROLE ' + legacy + ' NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE');
    legacyCreated = true;
    await admin.query('GRANT USAGE,CREATE ON SCHEMA public TO ' + legacy);
    await admin.query('GRANT REFERENCES ON companies,users TO ' + legacy);
    await admin.query('GRANT SELECT,REFERENCES ON visits,work_orders TO ' + legacy);
    await admin.query('GRANT EXECUTE ON FUNCTION public.business_actor_role(uuid,text) TO ' + legacy);
    await admin.query('ALTER TABLE public.staff_tasks OWNER TO ' + legacy);
    for (const m of ['0061_smart_task_effect_receipts', '0070_smart_task_record_effects', '0075_smart_task_quote_review']) {
      await admin.query('SET ROLE ' + legacy);
      try { await admin.query(readMigration(m)); } finally { await admin.query('RESET ROLE'); }
    }

    // Two old open quotes for A; B has none.
    const client = (await admin.query("INSERT INTO clients(company_id,name) VALUES($1,'Synthetic') RETURNING id", [A])).rows[0].id;
    for (const days of [5, 8]) {
      const id = (await admin.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency,expires_at) VALUES($1,$2,1000,0,1000,'AUD',now()+interval '30 days') RETURNING id", [A, client])).rows[0].id;
      await admin.query("UPDATE estimates SET status='sent' WHERE id=$1", [id]);
      await admin.query('SET session_replication_role=replica');
      await admin.query('UPDATE estimates SET sent_at=now()-make_interval(days=>$2::int) WHERE id=$1', [id, days]);
      await admin.query('SET session_replication_role=DEFAULT');
    }

    let allow = true;
    const calls = [];
    const deps = { pool, authorize: async (input) => { calls.push(input); return allow; }, timezone: async () => 'Australia/Melbourne' };
    const settings = (co, actor) => createOverdueSettings({ companyId: co, actorUserId: actor }, deps, QUOTE_REVIEW_SPEC);

    const initial = await settings(A, 'a-owner').get();
    assert.deepEqual(initial, { taskId: 'quote-follow-up', state: 'not_configured', revision: null, version: null, scheduleRegistered: false, timezone: null, at: '09:30', minimumCount: 1, customerContact: false });
    await assert.rejects(settings(A, 'a-member').get(), { code: 'forbidden' });
    allow = false;
    await assert.rejects(settings(A, 'a-owner').change(activate(null)), { code: 'forbidden' });
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_heads')).rows[0].n, 0);
    allow = true;
    calls.length = 0;
    const active = await settings(A, 'a-owner').change(activate(null));
    assert.deepEqual(active, { taskId: 'quote-follow-up', state: 'active', revision: 2, version: '1.0.0', scheduleRegistered: true, timezone: 'Australia/Melbourne', at: '09:30', minimumCount: 1, customerContact: false });
    // Activation asks the live policy for exactly the quote read and the internal task write.
    assert.deepEqual(calls.map((c) => c.action ?? null), [null, 'quotes.outstanding_summary', 'staff_tasks.create']);
    await settings(B, 'b-owner').change(activate(null));

    // Simulate a scheduler outage spanning two 09:30 slots by aging the cursor (guard triggers bypassed for the fixture).
    await admin.query('SET session_replication_role=replica');
    await admin.query("UPDATE smart_task_calendar_cursors SET watermark_ms=watermark_ms-$1::bigint,anchor_date=anchor_date-3 WHERE task_id='quote-follow-up'", [3 * DAY]);
    await admin.query('SET session_replication_role=DEFAULT');
    const now = Number((await admin.query('SELECT floor(extract(epoch FROM now())*1000)::bigint::text AS ms')).rows[0].ms);
    const run = { pool, now: () => now, authorize: async () => allow };
    const tick = (co, extra = {}) => tickTenantOverdueSchedule(co, { ...run, ...extra }, QUOTE_REVIEW_SPEC);

    await assert.rejects(tick(A, { authorize: async () => false }), /quote_schedule_authorization_denied/);
    const advanced = await tick(A);
    assert.equal(advanced.status, 'advanced');
    assert.ok(advanced.processed >= 2);
    assert.equal((await tick(A)).status, 'current');
    const tasks = (await admin.query('SELECT company_id,kind,title,description FROM staff_tasks ORDER BY created_at')).rows;
    assert.deepEqual(tasks, [{ company_id: A, kind: 'staff', title: 'Quotes awaiting a customer answer',
      description: 'Follow up quotes sent at least 3 days ago that are still waiting for a customer answer. Count at creation: 2.' }]);
    assert.deepEqual((await admin.query('SELECT company_id,effect FROM smart_task_effect_receipts')).rows, [{ company_id: A, effect: 'quote_follow_up_review' }]);
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM smart_task_run_claims WHERE company_id=$1 AND task_id='quote-follow-up' AND phase='completed'", [A])).rows[0].n, advanced.processed);
    // B's slots run and complete with nothing to follow up.
    const empty = await tick(B);
    assert.equal(empty.status, 'advanced');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks WHERE company_id=$1', [B])).rows[0].n, 0);
    // The overdue task is a different task with its own cursor; quote activation does not schedule it.
    assert.equal((await tickTenantOverdueSchedule(A, run)).status, 'inactive');
    const history = await settings(A, 'a-owner').history();
    assert.equal(history.length, advanced.processed);
    assert.ok(history.every((row) => row.version === '1.0.0' && row.phase === 'completed'));

    // HTTP: quote routes use their own rollout switch, never the overdue one.
    const quoteRollout = createOverdueRollout({ SMART_TASK_QUOTE_ENABLED: 'true', SMART_TASK_QUOTE_COMPANY_IDS: A, SMART_TASK_OVERDUE_ENABLED: 'true', SMART_TASK_OVERDUE_COMPANY_IDS: B }, QUOTE_REVIEW_SPEC);
    const app = express(); app.use(express.json());
    const sessions = new Map([['owner-a', { id: 'a-owner', companyId: A }], ['member-a', { id: 'a-member', companyId: A }], ['owner-b', { id: 'b-owner', companyId: B }]]);
    registerOverdueSettingsRoutes(app, { pool, enabled: () => false, authorize: async () => false, timezone: deps.timezone, quote: quoteRollout,
      authenticate(req, res, next) { const user = sessions.get(req.get('authorization')); if (!user) { res.status(401).json({ error: 'Authentication required' }); return; } req.user = user; req.userId = user.id; next(); } });
    server = await new Promise((resolve, reject) => { const http = app.listen(0, '127.0.0.1', () => resolve(http)); http.once('error', reject); });
    const base = 'http://127.0.0.1:' + server.address().port + '/api/desk/business/smart-tasks/quote-follow-up';
    const call = async (token, method = 'GET', body, suffix = '') => {
      const response = await fetch(base + suffix, { method, headers: { ...(token ? { authorization: token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, ...await response.json() };
    };
    assert.equal((await call(null)).status, 401);
    assert.deepEqual(await call('member-a'), { status: 403, error: 'forbidden' });
    const read = await call('owner-a');
    assert.equal(read.status, 200);
    assert.equal(read.data.taskId, 'quote-follow-up');
    assert.equal(read.data.at, '09:30');
    assert.equal(read.data.rolloutEnabled, true);
    const readB = await call('owner-b');
    assert.equal(readB.data.rolloutEnabled, false);
    const preview = await call('owner-a', 'POST', {}, '/preview');
    assert.equal(preview.status, 200);
    assert.equal(preview.data.kind, 'matched');
    assert.equal((await call('owner-a', 'POST', { text: 'send quotes' }, '/preview')).status, 400);
    const runs = await call('owner-a', 'GET', undefined, '/history');
    assert.equal(runs.data.taskId, 'quote-follow-up');
    assert.equal(runs.data.runs.length, advanced.processed);
    // Pause from settings stops the schedule; a minimum change needs the task paused and versions it.
    const paused = await call('owner-a', 'PUT', { action: 'pause', expectedRevision: read.data.revision });
    assert.equal(paused.data.state, 'paused');
    assert.equal((await tick(A)).status, 'inactive');
    const configured = await call('owner-a', 'PUT', { minimumCount: 3, expectedRevision: paused.data.revision, confirmed: true }, '/configuration');
    assert.equal(configured.status, 200);
    assert.equal(configured.data.minimumCount, 3);
    assert.equal(configured.data.version, '1.0.1');
    // B is outside the quote rollout: pausing always works, activating through the route is refused.
    const pausedB = await call('owner-b', 'PUT', { action: 'pause', expectedRevision: readB.data.revision });
    assert.equal(pausedB.data.state, 'paused');
    assert.deepEqual(await call('owner-b', 'PUT', activate(pausedB.data.revision)), { status: 403, error: 'forbidden' });
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n, 1);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end(); await admin.end(); await scratch.drop();
    if (legacyCreated) { const cleanup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL || process.env.TENANT_PG_INTEGRATION_URL }); await cleanup.connect(); try { await cleanup.query('DROP ROLE ' + legacy); } finally { await cleanup.end(); } }
  }
});
