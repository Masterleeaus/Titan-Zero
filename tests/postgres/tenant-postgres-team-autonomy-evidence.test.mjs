// #489 / #931: approved team emails as earned-autonomy evidence (migrations 0085 and 0087), on real PostgreSQL with the
// restricted desk_app role. Owner decision, 22 December 2026: an email approved as written and sent counts; a declined
// draft is never recorded. Skipped unless TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';
import { createPostgresTeamAutonomyEvidence } from '../../server/workforce/runtime/team-autonomy-evidence.ts';
import { createAutonomyDashboardReader } from '../../server/modules/approvals/earned-autonomy-dashboard.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const key = (n) => createHash('sha256').update(`send-${n}`).digest('hex');

test('approved team emails build the 20-and-30 evidence; declines, strangers and repeats do not', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  try {
    await db.connect();
    await ensureRestrictedRole(db);
    await db.query(`CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false,name text NOT NULL DEFAULT '');
      CREATE TABLE user_company_memberships(user_id varchar REFERENCES users(id),company_id uuid REFERENCES companies(id),role text,PRIMARY KEY(user_id,company_id));
      CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid,user_id varchar,action text,resource_type text,resource_id varchar,metadata jsonb,severity text);
      GRANT USAGE ON SCHEMA public TO desk_app;`);
    await db.query('INSERT INTO companies VALUES($1),($2)', [A, B]);
    await db.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('member-a'),('owner-b')");
    await db.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('member-a',$1,'member'),('owner-b',$2,'owner')", [A, B]);
    await db.query(readMigration('0050_business_api_authority'));
    await db.query(readMigration('0085_workforce_customer_email_outbox'));
    await db.query(readMigration('0087_autonomy_output_evidence'));

    const sent = (company, n, approver, daysAgo, status = 'sent') => db.query(
      `INSERT INTO public.workforce_customer_email_outbox(company_id,idempotency_key,payload_sha256,approved_by,status,provider_message_id,settled_at)
       VALUES ($1,$2,$3,$4,$5,$6,now() - make_interval(days => $7))`,
      [company, key(n), createHash('sha256').update(`payload-${n}`).digest('hex'), approver, status, status === 'sent' ? `smtp-${n}` : null, daysAgo]);
    const writer = createPostgresTeamAutonomyEvidence(pool);
    const event = (n, overrides = {}) => ({ companyId: A, teamId: 'sales', producerId: 'quotes', risk: 'critical',
      approvedBy: 'dashboard:owner-a', idempotencyKey: key(n), ...overrides });

    // Twenty approved sends over 31 days, by the owner and an admin.
    for (let n = 0; n < 20; n++) {
      const approver = n % 2 === 0 ? 'dashboard:owner-a' : 'dashboard:admin-a';
      await sent(A, n, approver, 31 - Math.floor(n * 1.6));
      assert.equal(await writer.recordApprovedSend(event(n, { approvedBy: approver })), 'recorded', `send ${n}`);
    }
    assert.equal(await writer.recordApprovedSend(event(0)), 'duplicate', 'a repeat is not a second output');

    // Not recorded: a send that did not go out, a member approver, a mismatched approver, an unknown key, a bad team.
    await sent(A, 100, 'dashboard:owner-a', 0, 'unknown');
    assert.equal(await writer.recordApprovedSend(event(100)), 'skipped');
    await sent(A, 101, 'dashboard:member-a', 0);
    assert.equal(await writer.recordApprovedSend(event(101, { approvedBy: 'dashboard:member-a' })), 'skipped');
    await sent(A, 102, 'dashboard:owner-a', 0);
    assert.equal(await writer.recordApprovedSend(event(102, { approvedBy: 'dashboard:admin-a' })), 'skipped');
    assert.equal(await writer.recordApprovedSend(event(999)), 'skipped');
    assert.equal(await writer.recordApprovedSend(event(102, { teamId: 'growth' })), 'skipped');
    assert.equal(await writer.recordApprovedSend(event(102, { approvedBy: 'slack:U1' })), 'skipped');
    // Another company's owner cannot use company A's send record.
    assert.equal(await writer.recordApprovedSend(event(1, { companyId: B, approvedBy: 'dashboard:owner-b' })), 'skipped');

    const counts = (await db.query(`SELECT count(*)::int AS outputs,
      (SELECT count(*)::int FROM public.autonomy_output_verifications WHERE company_id=$1 AND verdict='correct') AS verified
      FROM public.autonomy_output_evidence WHERE company_id=$1`, [A])).rows[0];
    assert.deepEqual(counts, { outputs: 20, verified: 20 });

    // The owner's progress card shows the Sales email scope ready for review; it grants nothing.
    const dashboard = createAutonomyDashboardReader(pool);
    const view = (await dashboard.read(A, 'owner-a')).view;
    assert.equal(view.authorityGranted, false);
    const row = view.rows.find((r) => r.domain === 'sales' && r.action === 'customer_messages.send');
    assert.equal(row.status, 'qualified_for_review');
    assert.equal(row.verifiedOutputs, 20);
    assert.ok(row.observedDays >= 30);
    assert.equal((await dashboard.read(A, 'admin-a')).kind, 'forbidden', 'only the owner sees the card');
    assert.equal((await dashboard.read(B, 'owner-b')).view.rows.length, 0, 'company B sees none of it');

    // Nineteen outputs are not enough in a fresh scope (Finance Administration).
    for (let n = 200; n < 219; n++) {
      await sent(A, n, 'dashboard:owner-a', 40 - (n - 200) * 2);
      assert.equal(await writer.recordApprovedSend(event(n, { teamId: 'finance-admin' })), 'recorded');
    }
    const finance = (await dashboard.read(A, 'owner-a')).view.rows.find((r) => r.domain === 'finance-admin');
    assert.equal(finance.status, 'supervised');
    assert.equal(finance.verifiedOutputs, 19);

    // desk_app cannot write evidence directly or grant itself anything.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE desk_app');
      await client.query("SELECT set_config('app.company_id', $1, true)", [A]);
      await client.query('SAVEPOINT direct');
      await assert.rejects(client.query("INSERT INTO public.autonomy_output_evidence(company_id,domain,action,risk,policy_revision,output_id,output_version,final,supervised) VALUES($1,'sales','customer_messages.send','critical','team-email.v1','x','v',true,true)", [A]), { code: '42501' });
      await client.query('ROLLBACK TO SAVEPOINT direct');
      await assert.rejects(client.query("SELECT public.record_reviewed_autonomy_grant($1,'sales','customer_messages.send','critical','team-email.v1','e','g','owner-a',$2,$2,'auto',1,now()+interval '1 day')", [A, 'a'.repeat(64)]), { code: '42501' });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }

    await assert.rejects(db.query(readMigration('0087_autonomy_output_evidence', 'down')), /0087 down refused/);
  } finally {
    await pool.end().catch(() => {});
    await db.end().catch(() => {});
    await scratch.drop?.();
  }
});
