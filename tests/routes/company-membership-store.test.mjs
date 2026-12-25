// Licence: original TitanZero test code. No Mastra or VoltAgent source is copied.
// Issue #471 phase 3, PR #635: accepting an invitation and changing a company role are each one transaction.
// These tests drive the store with a fake client that records statements and can fail one of them.
// The same functions run against real PostgreSQL in tests/postgres/tenant-postgres-company-invitations.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptInvitationAtomically,
  setCompanyRoleAudited,
  transferCompanyOwnership,
  createInvitation,
  cancelInvitation,
  CLAIM_INVITATION_SQL,
  LOCK_INVITATION_ACTOR_SQL,
  REPLACE_OPEN_INVITATION_SQL,
  INSERT_INVITATION_SQL,
  CANCEL_INVITATION_SQL,
  LIST_OPEN_INVITATIONS_SQL,
  LOCK_OWNERS_SQL,
  LOCK_PAIR_SQL,
  ADD_MEMBERSHIP_SQL,
  LOCK_MEMBERSHIP_SQL,
  UPDATE_ROLE_SQL,
  RECORD_ROLE_CHANGE_SQL,
} from '../../server/routes/company-membership-store.ts';

const COMPANY = '11111111-1111-4111-8111-111111111111';

function fakeClient(answers = {}, failOn = null) {
  const calls = [];
  return {
    calls,
    async query(text, params) {
      calls.push(text);
      if (failOn && text === failOn) throw new Error('simulated failure');
      return { rows: answers[text] ?? [] };
    },
  };
}

test('accept: claim and membership insert commit together', async () => {
  const client = fakeClient({ [LOCK_INVITATION_ACTOR_SQL]:[{id:'u1'}], [CLAIM_INVITATION_SQL]: [{ companyId: COMPANY, role: 'member' }] });
  const result = await acceptInvitationAtomically(client, { invitationId: 'inv-1', userId: 'u1', email: 'one@example.test' });
  assert.deepEqual(result, { status: 'joined', companyId: COMPANY, role: 'member' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_INVITATION_ACTOR_SQL, CLAIM_INVITATION_SQL, ADD_MEMBERSHIP_SQL, 'COMMIT']);
});

test('accept: a failed membership insert rolls back the claim and reports the error', async () => {
  const client = fakeClient({ [LOCK_INVITATION_ACTOR_SQL]:[{id:'u1'}], [CLAIM_INVITATION_SQL]: [{ companyId: COMPANY, role: 'admin' }] }, ADD_MEMBERSHIP_SQL);
  await assert.rejects(acceptInvitationAtomically(client, { invitationId: 'inv-1', userId: 'u1', email: 'one@example.test' }), /simulated failure/);
  assert.deepEqual(client.calls, ['BEGIN', LOCK_INVITATION_ACTOR_SQL, CLAIM_INVITATION_SQL, ADD_MEMBERSHIP_SQL, 'ROLLBACK']);
  assert.ok(!client.calls.includes('COMMIT'));
});

test('accept: an invitation that is used, cancelled or expired is not claimed and nothing is inserted', async () => {
  const client = fakeClient({ [LOCK_INVITATION_ACTOR_SQL]:[{id:'u1'}] });
  assert.deepEqual(await acceptInvitationAtomically(client, { invitationId: 'inv-1', userId: 'u1', email: 'one@example.test' }), { status: 'used' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_INVITATION_ACTOR_SQL, CLAIM_INVITATION_SQL, 'ROLLBACK']);
  assert.match(CLAIM_INVITATION_SQL, /accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now\(\)/);
  assert.match(CLAIM_INVITATION_SQL, /email = lower\(\$3\)/, 'the claim only matches the invited email');
});

test('accept: unavailable current actor refuses before claim, and actor-lock errors roll back', async () => {
  assert.match(LOCK_INVITATION_ACTOR_SQL,/is_active IS TRUE AND is_deleted IS FALSE AND lower\(email\)=lower\(\$2\) FOR UPDATE/);
  for(const rows of [[],[{id:'different'}],[{id:'u1'},{id:'u1'}]]){
    const client=fakeClient({[LOCK_INVITATION_ACTOR_SQL]:rows});
    assert.deepEqual(await acceptInvitationAtomically(client,{invitationId:'inv-1',userId:'u1',email:'one@example.test'}),{status:'actor_unavailable'});
    assert.deepEqual(client.calls,['BEGIN',LOCK_INVITATION_ACTOR_SQL,'ROLLBACK']);
  }
  const failure=fakeClient({},LOCK_INVITATION_ACTOR_SQL);
  await assert.rejects(acceptInvitationAtomically(failure,{invitationId:'inv-1',userId:'u1',email:'one@example.test'}),/simulated failure/);
  assert.deepEqual(failure.calls,['BEGIN',LOCK_INVITATION_ACTOR_SQL,'ROLLBACK']);
});

test('role change: membership is locked, changed and recorded with old and new role in one transaction', async () => {
  const client = fakeClient({ [LOCK_MEMBERSHIP_SQL]: [{ role: 'member' }], [RECORD_ROLE_CHANGE_SQL]: [{ id: '7' }] });
  const result = await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: COMPANY, targetUserId: 'u1', newRole: 'owner' });
  assert.deepEqual(result, { status: 'changed', oldRole: 'member', newRole: 'owner', recordId: '7' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_MEMBERSHIP_SQL, UPDATE_ROLE_SQL, RECORD_ROLE_CHANGE_SQL, 'COMMIT']);
  assert.match(LOCK_MEMBERSHIP_SQL, /FOR UPDATE/);
  assert.match(RECORD_ROLE_CHANGE_SQL, /\(company_id, target_user_id, actor_user_id, old_role, new_role\)/);
});

test('role change: if the record cannot be written, the role change rolls back', async () => {
  const client = fakeClient({ [LOCK_MEMBERSHIP_SQL]: [{ role: 'member' }] }, RECORD_ROLE_CHANGE_SQL);
  await assert.rejects(
    setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: COMPANY, targetUserId: 'u1', newRole: 'owner' }),
    /simulated failure/,
  );
  assert.deepEqual(client.calls, ['BEGIN', LOCK_MEMBERSHIP_SQL, UPDATE_ROLE_SQL, RECORD_ROLE_CHANGE_SQL, 'ROLLBACK']);
});

test('role change: a user who is not a member is refused and nothing is written', async () => {
  const client = fakeClient();
  const result = await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: COMPANY, targetUserId: 'u9', newRole: 'admin' });
  assert.deepEqual(result, { status: 'not_member' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_OWNERS_SQL, LOCK_MEMBERSHIP_SQL, 'ROLLBACK']);
});

test('role change: the last owner cannot be demoted and nothing is written', async () => {
  const client = fakeClient({ [LOCK_OWNERS_SQL]: [{ user_id: 'u1' }], [LOCK_MEMBERSHIP_SQL]: [{ role: 'owner' }] });
  const result = await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: COMPANY, targetUserId: 'u1', newRole: 'admin' });
  assert.deepEqual(result, { status: 'last_owner' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_OWNERS_SQL, LOCK_MEMBERSHIP_SQL, 'ROLLBACK']);
  assert.match(LOCK_OWNERS_SQL, /role = 'owner'\s+ORDER BY user_id\s+FOR UPDATE/);
});

test('role change: an owner can be demoted while another owner remains', async () => {
  const client = fakeClient({
    [LOCK_OWNERS_SQL]: [{ user_id: 'u1' }, { user_id: 'u2' }],
    [LOCK_MEMBERSHIP_SQL]: [{ role: 'owner' }],
    [RECORD_ROLE_CHANGE_SQL]: [{ id: '8' }],
  });
  const result = await setCompanyRoleAudited(client, { actorUserId: 'admin-1', companyId: COMPANY, targetUserId: 'u1', newRole: 'member' });
  assert.deepEqual(result, { status: 'changed', oldRole: 'owner', newRole: 'member', recordId: '8' });
  assert.deepEqual(client.calls, ['BEGIN', LOCK_OWNERS_SQL, LOCK_MEMBERSHIP_SQL, UPDATE_ROLE_SQL, RECORD_ROLE_CHANGE_SQL, 'COMMIT']);
});

test('transfer: new owner promoted and old owner made admin in one transaction, each recorded', async () => {
  const client = fakeClient({
    [LOCK_PAIR_SQL]: [{ user_id: 'u1', role: 'owner' }, { user_id: 'u2', role: 'member' }],
    [RECORD_ROLE_CHANGE_SQL]: [{ id: '9' }],
  });
  const result = await transferCompanyOwnership(client, { actorUserId: 'admin-1', companyId: COMPANY, fromUserId: 'u1', toUserId: 'u2' });
  assert.equal(result.status, 'transferred');
  assert.deepEqual(client.calls, [
    'BEGIN', LOCK_OWNERS_SQL, LOCK_PAIR_SQL, UPDATE_ROLE_SQL, RECORD_ROLE_CHANGE_SQL, UPDATE_ROLE_SQL, RECORD_ROLE_CHANGE_SQL, 'COMMIT',
  ]);
});

test('transfer: if the second record fails, both role changes roll back', async () => {
  let records = 0;
  const client = {
    calls: [],
    async query(text) {
      this.calls.push(text);
      if (text === LOCK_PAIR_SQL) return { rows: [{ user_id: 'u1', role: 'owner' }, { user_id: 'u2', role: 'admin' }] };
      if (text === RECORD_ROLE_CHANGE_SQL && ++records === 2) throw new Error('simulated failure');
      return { rows: [{ id: '1' }] };
    },
  };
  await assert.rejects(
    transferCompanyOwnership(client, { actorUserId: 'admin-1', companyId: COMPANY, fromUserId: 'u1', toUserId: 'u2' }),
    /simulated failure/,
  );
  assert.equal(client.calls.at(-1), 'ROLLBACK');
  assert.ok(!client.calls.includes('COMMIT'));
});

test('transfer: refused when the named owner is not an owner, someone is not a member, or it is the same person', async () => {
  const notOwner = fakeClient({ [LOCK_PAIR_SQL]: [{ user_id: 'u1', role: 'admin' }, { user_id: 'u2', role: 'member' }] });
  assert.deepEqual(
    await transferCompanyOwnership(notOwner, { actorUserId: 'admin-1', companyId: COMPANY, fromUserId: 'u1', toUserId: 'u2' }),
    { status: 'not_owner' },
  );
  assert.equal(notOwner.calls.at(-1), 'ROLLBACK');
  const missing = fakeClient({ [LOCK_PAIR_SQL]: [{ user_id: 'u1', role: 'owner' }] });
  assert.deepEqual(
    await transferCompanyOwnership(missing, { actorUserId: 'admin-1', companyId: COMPANY, fromUserId: 'u1', toUserId: 'u9' }),
    { status: 'not_member' },
  );
  const same = fakeClient();
  assert.deepEqual(
    await transferCompanyOwnership(same, { actorUserId: 'admin-1', companyId: COMPANY, fromUserId: 'u1', toUserId: 'u1' }),
    { status: 'same_user' },
  );
  assert.deepEqual(same.calls, []);
});

test('invitations: create replaces the open invite in one transaction; every query is scoped to one company', async () => {
  const client = fakeClient({ [INSERT_INVITATION_SQL]: [{ id: 'inv-2' }] });
  const result = await createInvitation(client, {
    companyId: COMPANY, email: 'one@example.test', role: 'member', tokenHash: 'h', invitedBy: 'u1', expiresAt: new Date(),
  });
  assert.deepEqual(result, { id: 'inv-2' });
  assert.deepEqual(client.calls, ['BEGIN', REPLACE_OPEN_INVITATION_SQL, INSERT_INVITATION_SQL, 'COMMIT']);
  for (const q of [REPLACE_OPEN_INVITATION_SQL, LIST_OPEN_INVITATIONS_SQL, CANCEL_INVITATION_SQL]) {
    assert.match(q, /company_id = \$\d::uuid/);
  }
  assert.equal(await cancelInvitation(fakeClient(), { companyId: COMPANY, invitationId: 'inv-9' }), false);
});
