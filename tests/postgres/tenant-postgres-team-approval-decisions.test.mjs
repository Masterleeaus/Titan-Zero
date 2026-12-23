// #489: deciding an Agent Team request on real PostgreSQL as restricted desk_app.
// Owner decisions, 16 December 2026: the owner or an admin decides; above the company amount ($1,000 by default)
// only the owner approves. The check and the write happen in one transaction with the request row locked.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createTeamApprovalDecisions } from '../../server/workforce/capabilities/team-approval-decisions.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-16T03:30:00Z');
const LATER = new Date('2026-12-16T05:30:00Z');
const EARLIER = new Date('2026-12-16T01:30:00Z');
const INV_LARGE = '33333333-3333-4333-8333-333333333333';
const INV_SMALL = '44444444-4444-4444-8444-444444444444';
const INV_B = '55555555-5555-4555-8555-555555555555';
const INV_MISSING = '66666666-6666-4666-8666-666666666666';
const PAYMENT = '77777777-7777-4777-8777-777777777777';

test('team requests: owner or admin decide, owner alone above the amount, one transaction, company pinned', { skip: enabled ? false : 'requires disposable PostgreSQL' }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  await db.connect();
  try {
    await ensureRestrictedRole(db);
    await db.query(`
      CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
      CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
      CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL REFERENCES companies(id),role text NOT NULL,PRIMARY KEY(user_id,company_id));
      CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,
        resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());
      GRANT USAGE ON SCHEMA public TO desk_app;`);
    await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')", [A, B]);
    await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-admin'),('a-member'),('b-owner')");
    await db.query(
      "INSERT INTO user_company_memberships VALUES('a-owner',$1,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member'),('b-owner',$2,'owner')",
      [A, B],
    );
    await db.query(readMigration('0010b_approvals'));
    await db.query(readMigration('0013_approvals_revoked_status'));
    // Use the registered tenant migration, not fixture-only grants.
    await db.query(readMigration('0095_approvals_tenant_authority'));
    await db.query(readMigration('0050_business_api_authority'));
    await db.query(readMigration('0067_team_approval_authority'));
    // The stored invoice amount, as 0048 keeps it, behind the same tenant policy. Payments are left out on purpose.
    await db.query(`
      CREATE TABLE service_invoices(id uuid NOT NULL, company_id uuid NOT NULL, total_cents integer NOT NULL, PRIMARY KEY(company_id,id));
      ALTER TABLE service_invoices ENABLE ROW LEVEL SECURITY;
      CREATE POLICY service_invoices_tenant ON service_invoices FOR ALL TO desk_app
        USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
      GRANT SELECT ON service_invoices TO desk_app;`);
    await db.query('INSERT INTO service_invoices VALUES($1,$4,500000),($2,$4,20000),($3,$5,1)', [INV_LARGE, INV_SMALL, INV_B, A, B]);

    const add = async (id, company, params, context, expiresAt = LATER, status = 'pending') => {
      await db.query(
        "INSERT INTO approvals(id,company_id,action,params,context,status,expires_at) VALUES($1,$2,'invoices.mark_sent',$3,$4,$5,$6)",
        [id, company, JSON.stringify(params), JSON.stringify(context), status, expiresAt],
      );
    };
    const team = { teamId: 'finance-admin', teamReason: 'finance_team', paramsSha256: 'x' };
    await add('small', A, { amountCents: 25_000 }, team);
    await add('large', A, { amountCents: 500_000 }, team);
    await add('unknown', A, { invoiceId: 'inv-1' }, team);
    await add('twice', A, { amountCents: 100, amount_cents: 900_000 }, team);
    await add('plain', A, { amountCents: 1 }, { paramsSha256: 'x' });
    await add('old', A, { amountCents: 1 }, team, EARLIER);
    await add('race', A, { amountCents: 50_000 }, team);
    await add('member', A, { amountCents: 1 }, team);
    await add('other', B, { amountCents: 1 }, team);
    await add('hidden-large', A, { invoiceId: INV_LARGE, amountCents: 100 }, team);
    await add('invoice-small', A, { invoice_id: INV_SMALL }, team);
    await add('invoice-other', A, { invoiceId: INV_B, amountCents: 1 }, team);
    await add('invoice-missing', A, { invoiceId: INV_MISSING, amountCents: 1 }, team);
    await add('invoice-disagree', A, { invoiceId: INV_SMALL, invoice_id: INV_LARGE }, team);
    await add('payment-unreadable', A, { paymentId: PAYMENT, amountCents: 1 }, team);

    const decisions = createTeamApprovalDecisions({ pool });
    const decide = (companyId, approvalId, actorUserId, decision = 'approved', reason) =>
      decisions.decide({ companyId, approvalId, actorUserId, decision, reason, now: NOW });
    const statusOf = async (id) => (await db.query('SELECT status, decided_by FROM approvals WHERE id=$1', [id])).rows[0];

    // An admin approves within $1,000.
    const small = await decide(A, 'small', 'a-admin', 'approved', 'looks right');
    assert.deepEqual(small, { kind: 'decided', approvalId: 'small', action: 'invoices.mark_sent', status: 'approved', amountCents: 25_000, teamId: 'finance-admin' });
    assert.deepEqual(await statusOf('small'), { status: 'approved', decided_by: 'dashboard:a-admin' });
    // The decision record the tool registry requires, bound to this row.
    const recorded = (await db.query('SELECT context FROM approvals WHERE id=$1', ['small'])).rows[0].context;
    assert.deepEqual(recorded.teamDecision, { approvalId: 'small', decision: 'approved', by: 'dashboard:a-admin' });
    assert.equal(recorded.teamId, 'finance-admin');

    // A small outgoing transfer must not inherit the admin threshold. Stored action,
    // not request-supplied context, determines the stricter authority check.
    for (const [id, action] of [['tiny-refund','refunds.issue'],['tiny-payroll','payroll.release'],['tiny-payout','payouts.send']]) {
      await add(id, A, { amountCents: 1 }, team);
      await db.query('UPDATE approvals SET action=$2 WHERE id=$1', [id,action]);
      assert.deepEqual(await decide(A,id,'a-admin'),{kind:'owner_required'});
      assert.equal((await statusOf(id)).status,'pending');
      assert.equal((await decide(A,id,'a-owner')).kind,'decided');
    }

    // Above $1,000 only the owner approves; the admin's attempt changes nothing.
    assert.deepEqual(await decide(A, 'large', 'a-admin'), { kind: 'owner_required' });
    assert.equal((await statusOf('large')).status, 'pending');
    assert.equal((await decide(A, 'large', 'a-owner')).kind, 'decided');

    // No amount, or two different amounts, goes to the owner. The admin can still say no.
    assert.deepEqual(await decide(A, 'unknown', 'a-admin'), { kind: 'owner_required' });
    assert.deepEqual(await decide(A, 'twice', 'a-admin'), { kind: 'owner_required' });
    const rejected = await decide(A, 'unknown', 'a-admin', 'rejected');
    assert.equal(rejected.kind, 'decided');
    assert.equal(rejected.status, 'rejected');
    assert.deepEqual(await statusOf('unknown'), { status: 'rejected', decided_by: 'dashboard:a-admin' });

    // A named invoice's stored amount governs: a $1 stated amount cannot hide a $5,000 invoice.
    assert.deepEqual(await decide(A, 'hidden-large', 'a-admin'), { kind: 'owner_required' });
    assert.equal((await statusOf('hidden-large')).status, 'pending');
    const hidden = await decide(A, 'hidden-large', 'a-owner');
    assert.equal(hidden.kind, 'decided');
    assert.equal(hidden.amountCents, 500_000);
    // A small stored invoice with no stated amount is within an admin's reach.
    const invoiceSmall = await decide(A, 'invoice-small', 'a-admin');
    assert.equal(invoiceSmall.kind, 'decided');
    assert.equal(invoiceSmall.amountCents, 20_000);
    // Another company's invoice, a missing one, two different ids, or a store that cannot be read: owner only.
    assert.deepEqual(await decide(A, 'invoice-other', 'a-admin'), { kind: 'owner_required' });
    assert.deepEqual(await decide(A, 'invoice-missing', 'a-admin'), { kind: 'owner_required' });
    assert.deepEqual(await decide(A, 'invoice-disagree', 'a-admin'), { kind: 'owner_required' });
    assert.deepEqual(await decide(A, 'payment-unreadable', 'a-admin'), { kind: 'owner_required' });

    // Members and outsiders never decide, either way.
    assert.deepEqual(await decide(A, 'member', 'a-member'), { kind: 'forbidden' });
    assert.deepEqual(await decide(A, 'member', 'a-member', 'rejected'), { kind: 'forbidden' });
    assert.deepEqual(await decide(A, 'member', 'b-owner'), { kind: 'forbidden' });
    assert.deepEqual(await decide(A, 'member', 'nobody'), { kind: 'forbidden' });
    assert.equal((await statusOf('member')).status, 'pending');

    // Only team requests go through here; expired and decided requests are refused.
    assert.deepEqual(await decide(A, 'plain', 'a-owner'), { kind: 'not_team' });
    assert.deepEqual(await decide(A, 'old', 'a-owner'), { kind: 'not_pending', status: 'expired' });
    assert.deepEqual(await decide(A, 'small', 'a-owner', 'rejected'), { kind: 'not_pending', status: 'approved' });
    assert.deepEqual(await decide(A, 'missing', 'a-owner'), { kind: 'not_found' });

    // Company pinned: B's row is invisible from A, and A's rows from B, even to an owner.
    assert.deepEqual(await decide(A, 'other', 'a-owner'), { kind: 'not_found' });
    assert.deepEqual(await decide(B, 'member', 'b-owner'), { kind: 'not_found' });
    assert.equal((await statusOf('other')).status, 'pending');

    // The owner and an admin racing on one request: exactly one decision lands.
    const raced = await Promise.all([decide(A, 'race', 'a-owner', 'approved'), decide(A, 'race', 'a-admin', 'rejected')]);
    assert.equal(raced.filter((r) => r.kind === 'decided').length, 1);
    assert.equal(raced.filter((r) => r.kind === 'not_pending').length, 1);

    // A lowered company amount applies at once.
    await db.query("INSERT INTO company_team_approval_limits(company_id,owner_only_above_cents,updated_by) VALUES($1,0,'a-owner')", [A]);
    await add('after-limit', A, { amountCents: 1 }, team);
    assert.deepEqual(await decide(A, 'after-limit', 'a-admin'), { kind: 'owner_required' });

    // Demotion takes the power away at once.
    await db.query("UPDATE user_company_memberships SET role='member' WHERE user_id='a-admin'");
    assert.deepEqual(await decide(A, 'after-limit', 'a-admin', 'rejected'), { kind: 'forbidden' });
    assert.equal((await statusOf('after-limit')).status, 'pending');
  } finally {
    await pool.end();
    await db.end();
    await scratch.drop();
  }
});
