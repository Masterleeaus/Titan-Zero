// Internal API v1 Smart Tasks (#1407 item 8) mounted scenario; run by tenant-postgres-api-v1-smart-tasks.test.mjs through tsx.
// Real JWT sign-in, owner/admin role, two-business isolation, the four owner Smart Tasks and cursor-listed runs.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './tenancy-migration-chain.mjs';

assert.ok(enabled, 'Disposable PostgreSQL opt-in required');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const scratch = await createScratchDatabase(), db = new pg.Client({ connectionString: scratch.url });
let server, pool, authPool;
try {
  await db.connect();
  await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
    action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for (const m of ['0010c_chatbot', '0014_workforce_tool_tables', '0017_user_company_memberships', '0030_tzfd_site_connections', '0041_company_invitations', '0041a_company_registry', '0044_clients_properties', '0044a_audit_company_scope', '0046_business_services', '0047_quote_job_foundation', '0048_service_invoices', '0079_service_invoice_payment_evidence', '0049_job_visits', '0050_business_api_authority', '0058_smart_task_definitions', '0059_smart_task_run_claims', '0060_smart_task_calendar_cursors', '0099_api_v1_customer_idempotency_receipts'])
    await db.query(readMigration(m));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')", [A, B]);
  await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-admin'),('a-member')");
  await db.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member')`, [A, B]);

  process.env.DATABASE_URL = scratch.url;
  delete process.env.AUTH_DATABASE_URL; delete process.env.AUTH_SECRETS_ISOLATED;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.DESK_APP_DB_ROLE = 'desk_app';
  const database = await import('../../../server/db.ts');
  pool = database.pool; authPool = database.authPool;
  const { withTenant } = await import('../../../server/infrastructure/database/tenant-context.ts');
  const { createDefinitionStore } = await import('../../../server/workforce/smart-tasks/definition-store.ts');
  const { getTemplate } = await import('../../../server/workforce/smart-tasks/templates.ts');

  // Alpha: overdue check active with its daily schedule, quote follow-up a draft. Beta: overdue check a draft.
  const scope = (co, fn) => withTenant(pool, co, fn, { appRole: 'desk_app' });
  await scope(A, c => createDefinitionStore(c).create(A, 'a-owner', getTemplate('overdue-invoice-check')));
  await scope(A, c => createDefinitionStore(c).create(A, 'a-owner', getTemplate('quote-follow-up')));
  await scope(B, c => createDefinitionStore(c).create(B, 'b-owner', getTemplate('overdue-invoice-check')));
  await db.query("UPDATE smart_task_heads SET state='active',revision=2,updated_at=now() WHERE company_id=$1 AND task_id='overdue-invoice-check'", [A]);
  await db.query(`INSERT INTO smart_task_calendar_cursors(company_id,task_id,task_version,head_revision,timezone,anchor_date,watermark_ms)
    SELECT company_id,task_id,current_version,revision,'Australia/Melbourne',(updated_at AT TIME ZONE 'Australia/Melbourne')::date,floor(extract(epoch FROM updated_at)*1000)::bigint
    FROM smart_task_heads WHERE company_id=$1 AND task_id='overdue-invoice-check'`, [A]);
  // Three Alpha runs at known times, one Beta run.
  for (const [co, key, phase, at] of [[A, 'a1', 'completed', '2026-12-20T22:00:00Z'], [A, 'a2', 'failed', '2026-12-21T22:00:00Z'], [A, 'a3', 'completed', '2026-12-22T22:00:00Z'], [B, 'b1', 'completed', '2026-12-22T22:00:00Z']])
    await db.query("INSERT INTO smart_task_run_claims(company_id,run_key,task_id,task_version,phase,created_at,updated_at) VALUES($1,$2,'overdue-invoice-check','1.0.0',$3,$4,$4)", [co, key.padEnd(64, '0'), phase, at]);

  const { generateShortAccessToken } = await import('../../../server/middleware/auth.ts');
  const { registerApiV1 } = await import('../../../server/api/v1/index.ts');
  const { createV1RateLimit } = await import('../../../server/api/v1/rate-limit.ts');
  const app = express(); app.use(express.json());
  // Production withTenant and SQL, with a one-shot deterministic concurrent writer between
  // the first head SELECT and cursor SELECT. No response/stored row is fabricated.
  let afterHeadRead;
  registerApiV1(app, {
    rateLimit: createV1RateLimit({ perMinute: 1000 }),
    transact: (company, work) => scope(company, client => work({
      release: (...args) => client.release(...args),
      async query(sql, values) {
        const result = await client.query(sql, values);
        if (afterHeadRead && sql.includes('SELECT h.*,v.definition FROM public.smart_task_heads') &&
            values?.[0] === A && values?.[1] === 'overdue-invoice-check') {
          const writer = afterHeadRead; afterHeadRead = undefined;
          await writer();
        }
        return result;
      },
    })),
  });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const token = (user, company) => generateShortAccessToken(user, 'admin', company);
  const owner = token('a-owner', A), admin = token('a-admin', A), member = token('a-member', A), other = token('b-owner', B);
  const call = async (path, auth) => {
    const res = await fetch(base + path, { headers: auth ? { authorization: 'Bearer ' + auth } : {} });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  // Sign-in and role.
  assert.equal((await call('/smart-tasks')).status, 401);
  assert.equal((await call('/smart-tasks', member)).status, 403);
  assert.equal((await call('/smart-tasks', token('a-owner', B))).status, 403);

  // The four owner Smart Tasks, in Settings order, with Alpha's own state.
  const list = await call('/smart-tasks', admin);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data.map(t => [t.id, t.state, t.revision]), [
    ['overdue-invoice-check', 'active', 2], ['quote-follow-up', 'draft', 1], ['booking-confirmation-reminder', 'not_configured', null], ['job-completion', 'not_configured', null]]);
  assert.equal(list.body.nextCursor, null);
  assert.deepEqual(list.body.data[0].schedule, { at: '09:00', timezone: 'Australia/Melbourne' });
  assert.equal(list.body.data[1].schedule, null);
  const paged = await call('/smart-tasks?limit=2', owner);
  assert.deepEqual(paged.body.data.map(t => t.id), ['overdue-invoice-check', 'quote-follow-up']);
  assert.deepEqual((await call(`/smart-tasks?limit=2&cursor=${paged.body.nextCursor}`, owner)).body.data.map(t => t.id), ['booking-confirmation-reminder', 'job-completion']);

  // Beta sees its own draft, never Alpha's active task.
  const beta = await call('/smart-tasks/overdue-invoice-check', other);
  assert.deepEqual([beta.body.data.state, beta.body.data.schedule], ['draft', null]);

  // Runs: Alpha's three, newest first, in pages; Beta's run never shows for Alpha and the reverse.
  const runs1 = await call('/smart-tasks/overdue-invoice-check/runs?limit=2', owner);
  assert.deepEqual(runs1.body.data.map(r => [r.runRef.slice(0, 2), r.phase]), [['a3', 'completed'], ['a2', 'failed']]);
  const runs2 = await call(`/smart-tasks/overdue-invoice-check/runs?limit=2&cursor=${runs1.body.nextCursor}`, owner);
  assert.deepEqual(runs2.body.data.map(r => r.runRef.slice(0, 2)), ['a1']);
  assert.equal(runs2.body.nextCursor, null);
  assert.deepEqual((await call('/smart-tasks/overdue-invoice-check/runs', other)).body.data.map(r => r.runRef.slice(0, 2)), ['b1']);
  assert.deepEqual((await call('/smart-tasks/quote-follow-up/runs', owner)).body.data, []);

  // Unknown tasks and malformed input.
  const unknown = await call('/smart-tasks/new-enquiry-routing', owner);
  assert.deepEqual([unknown.status, unknown.body.code], [404, 'NOT_FOUND']);
  assert.equal((await call('/smart-tasks/overdue-invoice-check/runs?cursor=bad', owner)).body.code, 'INVALID_CURSOR');
  assert.equal((await call('/smart-tasks?surprise=1', owner)).body.code, 'INVALID_REQUEST');

  // A real concurrent pause/resume and new schedule must not mix old head revision with the new cursor.
  afterHeadRead = async () => {
    await db.query("UPDATE smart_task_heads SET state='paused',revision=3,updated_at=now() WHERE company_id=$1 AND task_id='overdue-invoice-check'", [A]);
    await db.query("UPDATE smart_task_heads SET state='active',revision=4,updated_at=now() WHERE company_id=$1 AND task_id='overdue-invoice-check'", [A]);
    await db.query(`INSERT INTO smart_task_calendar_cursors(company_id,task_id,task_version,head_revision,timezone,anchor_date,watermark_ms)
      SELECT company_id,task_id,current_version,revision,'Australia/Perth',(updated_at AT TIME ZONE 'Australia/Perth')::date,floor(extract(epoch FROM updated_at)*1000)::bigint
      FROM smart_task_heads WHERE company_id=$1 AND task_id='overdue-invoice-check'`, [A]);
  };
  const mixed = await call('/smart-tasks/overdue-invoice-check', owner);
  assert.deepEqual([mixed.status, mixed.body.code], [503, 'SMART_TASK_SNAPSHOT_UNAVAILABLE']);
  assert.equal('data' in mixed.body, false, 'no mixed activation is exposed');
  const fresh = await call('/smart-tasks/overdue-invoice-check', owner);
  assert.deepEqual([fresh.status, fresh.body.data.revision, fresh.body.data.version, fresh.body.data.schedule.timezone], [200, 4, '1.0.0', 'Australia/Perth']);
  // If a pause removes the current cursor between reads, do not report the old active head plus null schedule either.
  afterHeadRead = async () => {
    await db.query("UPDATE smart_task_heads SET state='paused',revision=5,updated_at=now() WHERE company_id=$1 AND task_id='overdue-invoice-check'", [A]);
  };
  const pausedRace = await call('/smart-tasks', owner);
  assert.deepEqual([pausedRace.status, pausedRace.body.code], [503, 'SMART_TASK_SNAPSHOT_UNAVAILABLE']);
  assert.equal('data' in pausedRace.body, false, 'no mixed list is exposed');
  const paused = await call('/smart-tasks/overdue-invoice-check', owner);
  assert.deepEqual([paused.status, paused.body.data.state, paused.body.data.revision, paused.body.data.schedule], [200, 'paused', 5, null]);

  // Reads leave no audit receipts; current main customer routes and the generated contract remain mounted.
  assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n, 0);
  assert.deepEqual(await call('/customers', owner), {status:200,body:{data:[],nextCursor:null}});
  const doc = await call('/openapi.json', owner);
  assert.ok(doc.body.paths['/api/v1/customers'].get);
  assert.ok(doc.body.paths['/api/v1/services'].get);
  assert.ok(doc.body.paths['/api/v1/smart-tasks/{taskId}/runs'].get);
  assert.ok(doc.body.paths['/api/v1/smart-tasks/{taskId}'].get.responses['503']);
} finally {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  await pool?.end().catch(() => {}); await authPool?.end?.().catch(() => {});
  await db.end().catch(() => {}); await scratch.drop();
}
console.log('API_V1_SMART_TASKS_OK');
