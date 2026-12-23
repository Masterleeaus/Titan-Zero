// #931 / #489: owner grants for Agent Team customer emails and their use at dispatch (migrations 0085, 0087, 0092), on
// real PostgreSQL with the restricted desk_app role. Owner decision, 23 December 2026: at most 30 days or 50 emails.
// Skipped unless TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';
import { createPostgresTeamAutonomyEvidence } from '../../server/workforce/runtime/team-autonomy-evidence.ts';
import { createAutonomyDashboardReader } from '../../server/modules/approvals/earned-autonomy-dashboard.ts';
import { createTeamGrantConsumer, createTeamGrantDecisions, teamGrantConstraintsDigest } from '../../server/modules/approvals/earned-autonomy-team-grants.ts';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
const scope = { companyId: A, domain: 'sales', action: 'customer_messages.send', risk: 'critical', policyRevision: 'team-email.v1' };

test('owner grants cover team emails within 30 days or 50 emails, and stop on use-up, revoke, expiry, owner change or regression', { skip: !enabled }, async () => {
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
    await db.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('owner-b')");
    await db.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('owner-b',$2,'owner')", [A, B]);
    await db.query(readMigration('0050_business_api_authority'));
    await db.query(readMigration('0085_workforce_customer_email_outbox'));
    await db.query(readMigration('0087_autonomy_output_evidence'));
    await db.query(readMigration('0092_autonomy_team_grants'));
    await db.query(readMigration('0092_autonomy_team_grants'));

    // Twenty approved, sent Sales emails over 31 days.
    const writer = createPostgresTeamAutonomyEvidence(pool);
    for (let n = 0; n < 20; n++) {
      await db.query(`INSERT INTO public.workforce_customer_email_outbox(company_id,idempotency_key,payload_sha256,approved_by,status,provider_message_id,settled_at)
        VALUES ($1,$2,$3,'dashboard:owner-a','sent',$4,now() - make_interval(days => $5))`, [A, sha(`k${n}`), sha(`p${n}`), `smtp-${n}`, 31 - Math.floor(n * 1.6)]);
      assert.equal(await writer.recordApprovedSend({ ...scope, teamId: 'sales', producerId: 'quotes', approvedBy: 'dashboard:owner-a', idempotencyKey: sha(`k${n}`) }), 'recorded');
    }
    const dashboard = createAutonomyDashboardReader(pool);
    const card = async () => (await dashboard.read(A, 'owner-a')).view.rows.find((r) => r.domain === 'sales');
    const offered = await card();
    assert.equal(offered.status, 'qualified_for_review');
    assert.deepEqual({ maxActions: offered.offer.maxActions, maxDays: offered.offer.maxDays }, { maxActions: 50, maxDays: 30 });
    assert.equal(offered.offer.constraintsDigest, teamGrantConstraintsDigest());
    assert.equal(offered.grant, undefined);

    const decisions = createTeamGrantDecisions(pool);
    const request = (row, overrides = {}) => ({ expectedSnapshotDigest: row.offer.snapshotDigest, expectedConstraintsDigest: row.offer.constraintsDigest,
      maxActions: 3, days: 30, confirmed: true, ...overrides });
    // Refused: bad input, past the ceiling, stale evidence, an admin, a money scope, an unconfirmed request.
    assert.deepEqual(await decisions.grant(scope, 'owner-a', request(offered, { maxActions: 51 })), { ok: false, reason: 'invalid' });
    assert.deepEqual(await decisions.grant(scope, 'owner-a', request(offered, { days: 31 })), { ok: false, reason: 'invalid' });
    assert.deepEqual(await decisions.grant(scope, 'owner-a', request(offered, { confirmed: false })), { ok: false, reason: 'invalid' });
    assert.deepEqual(await decisions.grant(scope, 'owner-a', request(offered, { expectedSnapshotDigest: 'c'.repeat(64) })), { ok: false, reason: 'not_grantable' });
    assert.deepEqual(await decisions.grant(scope, 'admin-a', request(offered)), { ok: false, reason: 'not_grantable' });
    assert.deepEqual(await decisions.grant({ ...scope, action: 'payments.transfer' }, 'owner-a', request(offered)), { ok: false, reason: 'not_grantable' });

    const granted = await decisions.grant(scope, 'owner-a', request(offered));
    assert.equal(granted.ok, true);
    assert.equal(granted.grant.maxActions, 3);
    assert.ok(Date.parse(granted.grant.expiresAt) <= Date.now() + 30 * 86400000);
    const shown = await card();
    assert.equal(shown.offer, undefined);
    assert.deepEqual({ id: shown.grant.grantId, used: shown.grant.usedActions, max: shown.grant.maxActions }, { id: granted.grant.grantId, used: 0, max: 3 });

    const consumer = createTeamGrantConsumer(pool);
    const use = (n, overrides = {}) => consumer.consume({ companyId: A, teamId: 'sales', toolId: 'customer_messages.send', risk: 'critical', useKey: sha(`use${n}`), ...overrides });
    const raced = await Promise.all([use(1), use(2), use(3), use(4), use(5)]);
    assert.equal(raced.filter((g) => g === granted.grant.grantId).length, 3, 'exactly the granted number of emails, even when racing');
    assert.equal(raced.filter((g) => g === null).length, 2);
    const winner = [1, 2, 3, 4, 5][raced.findIndex((g) => g !== null)];
    assert.equal(await use(winner), granted.grant.grantId, 'a retry of a call that took a use may go on');
    assert.equal(await use(9), null, 'used up');
    assert.equal(await use(10, { teamId: 'operations' }), null, 'another team has no grant');
    assert.equal(await use(11, { companyId: B }), null, 'another company has no grant');
    assert.equal(await use(12, { toolId: 'refund_requests.create' }), null, 'money is never covered');
    const usedUp = await card();
    assert.equal(usedUp.grant, undefined);
    assert.ok(usedUp.offer, 'once used up, the owner can review and grant again');

    // Revoke: only the owner.
    const second = await decisions.grant(scope, 'owner-a', request(usedUp, { maxActions: 50 }));
    assert.equal(second.ok, true);
    assert.equal(await decisions.revoke(scope, 'admin-a', second.grant.grantId), false);
    assert.equal(await use(20), second.grant.grantId);
    assert.equal(await decisions.revoke(scope, 'owner-a', second.grant.grantId), true);
    assert.equal(await use(21), null, 'revoked');

    // Owner change: a grant stops working when its owner is no longer the owner.
    const third = await decisions.grant(scope, 'owner-a', request(await card(), { maxActions: 50 }));
    assert.equal(third.ok, true);
    await db.query("UPDATE user_company_memberships SET role='admin' WHERE user_id='owner-a'");
    assert.equal(await use(30), null);
    await db.query("UPDATE user_company_memberships SET role='owner' WHERE user_id='owner-a'");
    assert.equal(await use(31), third.grant.grantId);

    // A changed ceiling stops older grants.
    const wrongCeiling = await withTenant(pool, A, (c) => c.query("SELECT public.consume_autonomy_grant($1,'sales','customer_messages.send','critical','team-email.v1',$2,$3) AS g",
      [A, 'd'.repeat(64), sha('use40')]), { appRole: 'desk_app' });
    assert.equal(wrongCeiling.rows[0].g, null);

    // Expiry.
    await db.query("UPDATE public.autonomy_reviewed_grants SET granted_at=now()-interval '31 days', expires_at=now()-interval '1 second' WHERE grant_id=$1", [third.grant.grantId]);
    assert.equal(await use(41), null, 'expired');

    // Regression: marking a sent email wrong ends the supervision period and the grant with it.
    const fourth = await decisions.grant(scope, 'owner-a', request(await card(), { maxActions: 50 }));
    assert.equal(fourth.ok, true);
    await withTenant(pool, A, (c) => c.query("SELECT public.verify_autonomy_output($1,'owner-a','sales','customer_messages.send','critical','team-email.v1',$2,$3,1,'incorrect')",
      [A, sha('k0'), sha('p0')]), { appRole: 'desk_app' });
    assert.equal(await use(50), null);
    const status = (await db.query('SELECT status, revocation_reason FROM public.autonomy_reviewed_grants WHERE grant_id=$1', [fourth.grant.grantId])).rows[0];
    assert.deepEqual(status, { status: 'revoked', revocation_reason: 'epoch_interrupted' });
    assert.notEqual((await card()).status, 'qualified_for_review');

    // desk_app cannot write uses directly.
    await assert.rejects(withTenant(pool, A, (c) => c.query("INSERT INTO public.autonomy_grant_uses VALUES($1,'sales','customer_messages.send','critical','team-email.v1',$2,$3)",
      [A, fourth.grant.grantId, sha('direct')]), { appRole: 'desk_app' }), { code: '42501' });

    await assert.rejects(db.query(readMigration('0092_autonomy_team_grants', 'down')), /0092 down refused/);
  } finally {
    await pool.end().catch(() => {});
    await db.end().catch(() => {});
    await scratch.drop?.();
  }
});
