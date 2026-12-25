// Licence: original TitanZero test code. No Mastra or VoltAgent source is copied.
// Issue #471 phase 3, PR #635: against real PostgreSQL, with two companies and two users:
// - creating, listing and cancelling invitations only touches the given (active) company;
// - only the invited email can accept, and two racing accepts produce one membership;
// - accepting is all-or-nothing, and a role change is stored together with its company_role_changes record;
// - a company's last owner cannot be demoted, two owners demoting each other at once leave one owner, and an
//   ownership transfer moves both roles together;
// - the 0041 rollback keeps roles and the role-change record.
//
// Runs on a scratch database (CI job tenant-postgres). It uses the same store functions the routes use.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createScratchDatabase, enabled, readMigration } from './support/tenancy-migration-chain.mjs';
import {
  acceptInvitationAtomically,
  cancelInvitation,
  createInvitation,
  listOpenInvitations,
  setCompanyRoleAudited,
  transferCompanyOwnership,
} from '../../server/routes/company-membership-store.ts';

const SKIP = enabled ? false : 'set TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL (or TENANT_PG_INTEGRATION_URL)';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

async function withSchema(fn) {
  const scratch = await createScratchDatabase();
  const client = new pg.Client({ connectionString: scratch.url });
  await client.connect();
  try {
    await client.query(`CREATE TABLE users (id varchar PRIMARY KEY, email text NOT NULL, is_active boolean NOT NULL DEFAULT true, is_deleted boolean NOT NULL DEFAULT false)`);
    await client.query(`INSERT INTO users(id,email) VALUES ('u1', 'one@example.test'), ('u2', 'two@example.test'), ('admin-1', 'admin@example.test')`);
    await client.query(readMigration('0017_user_company_memberships'));
    await client.query(readMigration('0041_company_invitations'));
    await fn(client, scratch);
  } finally {
    await client.end();
    await scratch.drop();
  }
}

async function invite(client, companyId, email, role = 'member', expiresIn = '7 days') {
  const { rows } = await client.query(
    `INSERT INTO company_invitations (company_id, email, role, token_hash, expires_at)
     VALUES ($1::uuid, $2, $3, md5(random()::text), now() + $4::interval) RETURNING id::text AS id`,
    [companyId, email, role, expiresIn],
  );
  return rows[0].id;
}

const openInvite = async (client, id) =>
  (await client.query(`SELECT accepted_at IS NULL AS open FROM company_invitations WHERE id = $1::uuid`, [id])).rows[0].open;
const memberships = async (client, userId) =>
  (await client.query(`SELECT company_id::text AS company, role FROM user_company_memberships WHERE user_id = $1 ORDER BY company_id`, [userId])).rows;

test('a failed membership insert leaves the invitation open; a retry then joins once', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    const id = await invite(client, A, 'one@example.test', 'admin');
    await client.query(`CREATE FUNCTION fail_join() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'join blocked for test'; END $f$`);
    await client.query(`CREATE TRIGGER fail_join BEFORE INSERT ON user_company_memberships FOR EACH ROW EXECUTE FUNCTION fail_join()`);

    await assert.rejects(acceptInvitationAtomically(client, { invitationId: id, userId: 'u1', email: 'one@example.test' }), /join blocked for test/);
    assert.equal(await openInvite(client, id), true, 'the claim rolled back');
    assert.deepEqual(await memberships(client, 'u1'), []);

    await client.query(`DROP TRIGGER fail_join ON user_company_memberships`);
    assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: id, userId: 'u1', email: 'one@example.test' }), { status: 'joined', companyId: A, role: 'admin' });
    assert.equal(await openInvite(client, id), false);
    assert.deepEqual(await memberships(client, 'u1'), [{ company: A, role: 'admin' }]);

    assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: id, userId: 'u1', email: 'one@example.test' }), { status: 'used' });
  });
});

test('expired or cancelled invitations are not claimed', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    const expired = await invite(client, A, 'one@example.test', 'member', '-1 minute');
    assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: expired, userId: 'u1', email: 'one@example.test' }), { status: 'used' });
    const cancelled = await invite(client, B, 'one@example.test');
    await client.query(`UPDATE company_invitations SET revoked_at = now() WHERE id = $1::uuid`, [cancelled]);
    assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: cancelled, userId: 'u1', email: 'one@example.test' }), { status: 'used' });
    assert.deepEqual(await memberships(client, 'u1'), []);
  });
});

test('a role change and its record commit together; a failed record undoes the change', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    await client.query(`INSERT INTO user_company_memberships (user_id, company_id) VALUES ('u2', $1::uuid), ('u2', $2::uuid)`, [A, B]);

    const changed = await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u2', newRole: 'owner' });
    assert.equal(changed.status, 'changed');
    assert.equal(changed.oldRole, 'member');
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }, { company: B, role: 'member' }]);
    const { rows: records } = await client.query(
      `SELECT company_id::text AS company, target_user_id, actor_user_id, old_role, new_role FROM company_role_changes`);
    assert.deepEqual(records, [{ company: A, target_user_id: 'u2', actor_user_id: 'admin-1', old_role: 'member', new_role: 'owner' }]);

    await client.query(`CREATE FUNCTION fail_record() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'record blocked for test'; END $f$`);
    await client.query(`CREATE TRIGGER fail_record BEFORE INSERT ON company_role_changes FOR EACH ROW EXECUTE FUNCTION fail_record()`);
    await assert.rejects(
      setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: B, targetUserId: 'u2', newRole: 'admin' }),
      /record blocked for test/,
    );
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }, { company: B, role: 'member' }], 'role unchanged');

    assert.deepEqual(
      await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: B, targetUserId: 'u1', newRole: 'admin' }),
      { status: 'not_member' },
    );
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM company_role_changes`)).rows[0].n, 1);
  });
});

async function connect(url) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
}

const newInvite = (client, companyId, email, role = 'member') =>
  createInvitation(client, {
    companyId, email, role, tokenHash: `hash-${Math.random()}`, invitedBy: 'u1', expiresAt: new Date(Date.now() + 86400000),
  });

test('create, list and cancel only touch the active company; sending again replaces the open invite', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    const a1 = await newInvite(client, A, 'one@example.test');
    const a2 = await newInvite(client, A, 'one@example.test', 'admin');
    const b1 = await newInvite(client, B, 'two@example.test');

    const listA = await listOpenInvitations(client, A);
    assert.deepEqual(listA.map((r) => r.id), [a2.id], 'only the newest invite for that email is open, and only company A');
    assert.deepEqual((await listOpenInvitations(client, B)).map((r) => r.id), [b1.id]);

    assert.equal(await cancelInvitation(client, { companyId: A, invitationId: b1.id }), false, "A cannot cancel B's invite");
    assert.equal(await openInvite(client, b1.id), true);
    assert.equal((await client.query(`SELECT revoked_at IS NULL AS open FROM company_invitations WHERE id = $1::uuid`, [b1.id])).rows[0].open, true);
    assert.equal(await cancelInvitation(client, { companyId: A, invitationId: a2.id }), true);
    assert.equal(await cancelInvitation(client, { companyId: A, invitationId: a2.id }), false, 'cancelling twice does nothing');
    assert.deepEqual(await listOpenInvitations(client, A), []);
    assert.ok(a1.id);
  });
});

test('only the invited email can accept, and the check ignores case', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    const { id } = await newInvite(client, A, 'one@example.test');
    assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: id, userId: 'u2', email: 'two@example.test' }), { status: 'used' });
    assert.deepEqual(await memberships(client, 'u2'), []);
    assert.equal(await openInvite(client, id), true, 'a wrong email leaves the invite open for the right person');
    assert.deepEqual(
      await acceptInvitationAtomically(client, { invitationId: id, userId: 'u1', email: 'One@Example.Test' }),
      { status: 'joined', companyId: A, role: 'member' },
    );
  });
});

test('current suspended, deleted or changed-email actors cannot consume the invitation', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    const id=await invite(client,A,'one@example.test');
    for(const statement of [
      "UPDATE users SET is_active=false WHERE id='u1'",
      "UPDATE users SET is_deleted=true WHERE id='u1'",
      "UPDATE users SET email='replacement@example.test' WHERE id='u1'"
    ]){
      await client.query(statement);
      assert.deepEqual(await acceptInvitationAtomically(client,{invitationId:id,userId:'u1',email:'one@example.test'}),{status:'actor_unavailable'});
      assert.equal(await openInvite(client,id),true);
      assert.deepEqual(await memberships(client,'u1'),[]);
      await client.query("UPDATE users SET is_active=true,is_deleted=false,email='one@example.test' WHERE id='u1'");
    }
    assert.deepEqual(await acceptInvitationAtomically(client,{invitationId:id,userId:'u1',email:'one@example.test'}),{status:'joined',companyId:A,role:'member'});
    assert.deepEqual(await memberships(client,'u1'),[{company:A,role:'member'}]);
  });
});

test('two accepts racing on one invitation produce exactly one membership', { skip: SKIP }, async () => {
  await withSchema(async (client, scratch) => {
    const { id } = await newInvite(client, A, 'one@example.test');
    const [c1, c2] = await Promise.all([connect(scratch.url), connect(scratch.url)]);
    try {
      const results = await Promise.all([
        acceptInvitationAtomically(c1, { invitationId: id, userId: 'u1', email: 'one@example.test' }),
        acceptInvitationAtomically(c2, { invitationId: id, userId: 'u1', email: 'one@example.test' }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), ['joined', 'used']);
    } finally {
      await Promise.all([c1.end(), c2.end()]);
    }
    assert.deepEqual(await memberships(client, 'u1'), [{ company: A, role: 'member' }]);
  });
});

test('the last owner cannot be demoted; with a second owner one of them can step down', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    await client.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ('u1', $1::uuid, 'owner'), ('u2', $1::uuid, 'member')`, [A]);
    assert.deepEqual(
      await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u1', newRole: 'admin' }),
      { status: 'last_owner' },
    );
    assert.deepEqual(await memberships(client, 'u1'), [{ company: A, role: 'owner' }]);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM company_role_changes`)).rows[0].n, 0);

    assert.equal((await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u2', newRole: 'owner' })).status, 'changed');
    assert.equal((await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u1', newRole: 'member' })).status, 'changed');
    assert.deepEqual(
      await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u2', newRole: 'member' }),
      { status: 'last_owner' },
    );
  });
});

test('two owners demoted at the same moment leave one owner, never none', { skip: SKIP }, async () => {
  await withSchema(async (client, scratch) => {
    await client.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ('u1', $1::uuid, 'owner'), ('u2', $1::uuid, 'owner')`, [A]);
    const [c1, c2] = await Promise.all([connect(scratch.url), connect(scratch.url)]);
    try {
      const results = await Promise.all([
        setCompanyRoleAudited(c1, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u1', newRole: 'admin' }),
        setCompanyRoleAudited(c2, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u2', newRole: 'admin' }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), ['changed', 'last_owner']);
    } finally {
      await Promise.all([c1.end(), c2.end()]);
    }
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM user_company_memberships WHERE company_id = $1::uuid AND role = 'owner'`, [A]);
    assert.equal(rows[0].n, 1);
  });
});

test('transferring ownership moves both roles together, with a record for each', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    await client.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ('u1', $1::uuid, 'owner'), ('u2', $1::uuid, 'member'), ('u2', $2::uuid, 'member')`, [A, B]);
    const result = await transferCompanyOwnership(client, { actorUserId: 'admin-1', companyId: A, fromUserId: 'u1', toUserId: 'u2' });
    assert.equal(result.status, 'transferred');
    assert.deepEqual(await memberships(client, 'u1'), [{ company: A, role: 'admin' }]);
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }, { company: B, role: 'member' }], 'company B untouched');
    const { rows: records } = await client.query(`SELECT target_user_id, old_role, new_role FROM company_role_changes ORDER BY id`);
    assert.deepEqual(records, [
      { target_user_id: 'u2', old_role: 'member', new_role: 'owner' },
      { target_user_id: 'u1', old_role: 'owner', new_role: 'admin' },
    ]);

    // A failed second record undoes the whole transfer.
    await client.query(`CREATE FUNCTION fail_second() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN IF NEW.new_role = 'admin' THEN RAISE EXCEPTION 'second record blocked for test'; END IF; RETURN NEW; END $f$`);
    await client.query(`CREATE TRIGGER fail_second BEFORE INSERT ON company_role_changes FOR EACH ROW EXECUTE FUNCTION fail_second()`);
    await assert.rejects(
      transferCompanyOwnership(client, { actorUserId: 'admin-1', companyId: A, fromUserId: 'u2', toUserId: 'u1' }),
      /second record blocked for test/,
    );
    assert.deepEqual(await memberships(client, 'u1'), [{ company: A, role: 'admin' }], 'promotion rolled back');
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }, { company: B, role: 'member' }]);
  });
});

test('the 0041 rollback removes invitations but keeps roles and the role-change record; 0041 re-applies cleanly', { skip: SKIP }, async () => {
  await withSchema(async (client) => {
    await client.query(`INSERT INTO user_company_memberships (user_id, company_id) VALUES ('u2', $1::uuid)`, [A]);
    await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: A, targetUserId: 'u2', newRole: 'owner' });
    await newInvite(client, A, 'one@example.test');

    await client.query(readMigration('0041_company_invitations', 'down'));
    assert.equal((await client.query(`SELECT to_regclass('company_invitations') IS NULL AS gone`)).rows[0].gone, true);
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }]);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM company_role_changes`)).rows[0].n, 1);

    await client.query(readMigration('0041_company_invitations'));
    assert.deepEqual(await memberships(client, 'u2'), [{ company: A, role: 'owner' }], 're-applying does not reset roles');
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM company_role_changes`)).rows[0].n, 1);
    assert.deepEqual(await listOpenInvitations(client, A), []);
  });
});
