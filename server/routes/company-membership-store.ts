// Company invitation and membership SQL (#471 phase 3).
//
// Each function takes one dedicated database client (a pg PoolClient in the app, a pg Client in the
// real-Postgres tests). Every statement is scoped to the company it is given, so the routes pass the
// caller's active company and nothing else.
//
// - createInvitation: cancels any open invite for the same company and email and inserts the new one, together.
// - listOpenInvitations / cancelInvitation: only touch the given company's invitations.
// - acceptInvitationAtomically: claims the invitation (only while it is open, unexpired and addressed to the
//   accepting user's email) and adds the membership together. If the membership insert fails, the claim rolls
//   back and the invitation can still be used. Two accepts racing on one invitation produce one membership.
// - setCompanyRoleAudited: locks the membership, changes its role and writes a company_role_changes row
//   (actor, company, target user, old role, new role) together. No role change is stored without its record.
//   A company's last owner cannot be demoted; name another owner first, or use transferCompanyOwnership.
// - transferCompanyOwnership: makes one member owner and the current owner admin in one transaction, with
//   a record for each change.
//
// No express or drizzle imports, so the same code runs in the route and in the tests.

import type { CompanyRole } from "./company-invitations";

export interface QueryClient {
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

async function inTransaction<T>(client: QueryClient, work: () => Promise<{ commit: boolean; value: T }>): Promise<T> {
  await client.query("BEGIN");
  try {
    const { commit, value } = await work();
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The original error matters more than a failed rollback; the pool discards a broken client.
    }
    throw error;
  }
}

export const REPLACE_OPEN_INVITATION_SQL = `UPDATE company_invitations SET revoked_at = now()
 WHERE company_id = $1::uuid AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL`;

export const INSERT_INVITATION_SQL = `INSERT INTO company_invitations (company_id, email, role, token_hash, invited_by, expires_at)
VALUES ($1::uuid, $2, $3, $4, $5, $6)
RETURNING id::text AS id`;

export async function createInvitation(
  client: QueryClient,
  params: { companyId: string; email: string; role: string; tokenHash: string; invitedBy: string; expiresAt: Date },
): Promise<{ id: string }> {
  // Sending again replaces the open invite for this email, so only the newest link works.
  return inTransaction(client, async () => {
    await client.query(REPLACE_OPEN_INVITATION_SQL, [params.companyId, params.email]);
    const inserted = await client.query(INSERT_INVITATION_SQL, [
      params.companyId,
      params.email,
      params.role,
      params.tokenHash,
      params.invitedBy,
      params.expiresAt,
    ]);
    return { commit: true, value: { id: String(inserted.rows[0]?.id ?? "") } };
  });
}

export const LIST_OPEN_INVITATIONS_SQL = `SELECT id::text AS id, email, role, expires_at AS "expiresAt", created_at AS "createdAt"
  FROM company_invitations
 WHERE company_id = $1::uuid AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
 ORDER BY created_at DESC`;

export async function listOpenInvitations(client: QueryClient, companyId: string): Promise<Array<Record<string, unknown>>> {
  return (await client.query(LIST_OPEN_INVITATIONS_SQL, [companyId])).rows;
}

export const CANCEL_INVITATION_SQL = `UPDATE company_invitations SET revoked_at = now()
 WHERE id = $1::uuid AND company_id = $2::uuid AND accepted_at IS NULL AND revoked_at IS NULL
 RETURNING id::text AS id`;

/** True when an open invitation of this company was cancelled. Another company's invitation is never touched. */
export async function cancelInvitation(client: QueryClient, params: { companyId: string; invitationId: string }): Promise<boolean> {
  return (await client.query(CANCEL_INVITATION_SQL, [params.invitationId, params.companyId])).rows.length > 0;
}

// Lock the current actor identity before claiming a single-use invitation.
// A stale route snapshot cannot consume an invitation after email or account status changes.
export const LOCK_INVITATION_ACTOR_SQL = `SELECT id FROM public.users WHERE id=$1 AND is_active IS TRUE AND is_deleted IS FALSE AND lower(email)=lower($2) FOR UPDATE`;

export const CLAIM_INVITATION_SQL = `UPDATE company_invitations
   SET accepted_at = now(), accepted_by = $2
 WHERE id = $1::uuid AND email = lower($3) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
 RETURNING company_id::text AS "companyId", role`;

export const ADD_MEMBERSHIP_SQL = `INSERT INTO user_company_memberships (user_id, company_id, role)
VALUES ($1, $2::uuid, $3)
ON CONFLICT (user_id, company_id) DO NOTHING`;

export type AcceptResult = { status: "joined"; companyId: string; role: string } | { status: "used" } | { status: "actor_unavailable" };

export async function acceptInvitationAtomically(
  client: QueryClient,
  params: { invitationId: string; userId: string; email: string },
): Promise<AcceptResult> {
  // "used" covers every invitation this user cannot claim now: taken, cancelled, expired or addressed to
  // another email. The route has already told the user which, so this is the last line of defence.
  return inTransaction<AcceptResult>(client, async () => {
    const actor = await client.query(LOCK_INVITATION_ACTOR_SQL, [params.userId, params.email]);
    if (actor.rows.length !== 1 || actor.rows[0].id !== params.userId) return { commit: false, value: { status: "actor_unavailable" } };
    const claimed = await client.query(CLAIM_INVITATION_SQL, [params.invitationId, params.userId, params.email]);
    const row = claimed.rows[0];
    if (!row) return { commit: false, value: { status: "used" } };
    const companyId = String(row.companyId);
    const role = String(row.role);
    await client.query(ADD_MEMBERSHIP_SQL, [params.userId, companyId, role]);
    return { commit: true, value: { status: "joined", companyId, role } };
  });
}

// Locks every owner row of the company, in a fixed order so two demotions cannot deadlock. Under READ
// COMMITTED a row that another transaction demoted while we waited no longer matches and drops out, so two
// owners demoting each other at once cannot both succeed.
export const LOCK_OWNERS_SQL = `SELECT user_id FROM user_company_memberships
 WHERE company_id = $1::uuid AND role = 'owner'
 ORDER BY user_id
 FOR UPDATE`;

export const LOCK_MEMBERSHIP_SQL = `SELECT role FROM user_company_memberships
 WHERE user_id = $1 AND company_id = $2::uuid
 FOR UPDATE`;

export const UPDATE_ROLE_SQL = `UPDATE user_company_memberships SET role = $3
 WHERE user_id = $1 AND company_id = $2::uuid`;

export const RECORD_ROLE_CHANGE_SQL = `INSERT INTO company_role_changes
  (company_id, target_user_id, actor_user_id, old_role, new_role)
VALUES ($1::uuid, $2, $3, $4, $5)
RETURNING id::text AS id`;

export type RoleChangeResult =
  | { status: "changed"; oldRole: string; newRole: CompanyRole; recordId: string }
  | { status: "not_member" }
  | { status: "last_owner" };

export async function setCompanyRoleAudited(
  client: QueryClient,
  params: { actorUserId: string; companyId: string; targetUserId: string; newRole: CompanyRole },
): Promise<RoleChangeResult> {
  return inTransaction<RoleChangeResult>(client, async () => {
    const owners =
      params.newRole === "owner"
        ? null
        : (await client.query(LOCK_OWNERS_SQL, [params.companyId])).rows.map((row) => String(row.user_id));
    const locked = await client.query(LOCK_MEMBERSHIP_SQL, [params.targetUserId, params.companyId]);
    const current = locked.rows[0];
    if (!current) return { commit: false, value: { status: "not_member" } };
    const oldRole = String(current.role);
    if (owners && oldRole === "owner" && owners.filter((id) => id !== params.targetUserId).length === 0) {
      return { commit: false, value: { status: "last_owner" } };
    }
    await client.query(UPDATE_ROLE_SQL, [params.targetUserId, params.companyId, params.newRole]);
    const recorded = await client.query(RECORD_ROLE_CHANGE_SQL, [
      params.companyId,
      params.targetUserId,
      params.actorUserId,
      oldRole,
      params.newRole,
    ]);
    const recordId = String(recorded.rows[0]?.id ?? "");
    return { commit: true, value: { status: "changed", oldRole, newRole: params.newRole, recordId } };
  });
}

export const LOCK_PAIR_SQL = `SELECT user_id, role FROM user_company_memberships
 WHERE company_id = $1::uuid AND user_id IN ($2, $3)
 ORDER BY user_id
 FOR UPDATE`;

export type TransferResult =
  | { status: "transferred"; recordIds: [string, string] }
  | { status: "not_member" }
  | { status: "not_owner" }
  | { status: "same_user" };

/**
 * Hands ownership from one member to another in one transaction: the new owner is promoted and the old one
 * becomes admin, each with a company_role_changes record. Either both changes commit or neither does.
 */
export async function transferCompanyOwnership(
  client: QueryClient,
  params: { actorUserId: string; companyId: string; fromUserId: string; toUserId: string },
): Promise<TransferResult> {
  if (params.fromUserId === params.toUserId) return { status: "same_user" };
  return inTransaction<TransferResult>(client, async () => {
    await client.query(LOCK_OWNERS_SQL, [params.companyId]);
    const locked = await client.query(LOCK_PAIR_SQL, [params.companyId, params.fromUserId, params.toUserId]);
    const roleOf = new Map(locked.rows.map((row) => [String(row.user_id), String(row.role)]));
    const fromRole = roleOf.get(params.fromUserId);
    const toRole = roleOf.get(params.toUserId);
    if (fromRole === undefined || toRole === undefined) return { commit: false, value: { status: "not_member" } };
    if (fromRole !== "owner") return { commit: false, value: { status: "not_owner" } };

    await client.query(UPDATE_ROLE_SQL, [params.toUserId, params.companyId, "owner"]);
    const promoted = await client.query(RECORD_ROLE_CHANGE_SQL, [params.companyId, params.toUserId, params.actorUserId, toRole, "owner"]);
    await client.query(UPDATE_ROLE_SQL, [params.fromUserId, params.companyId, "admin"]);
    const demoted = await client.query(RECORD_ROLE_CHANGE_SQL, [params.companyId, params.fromUserId, params.actorUserId, "owner", "admin"]);
    return {
      commit: true,
      value: { status: "transferred", recordIds: [String(promoted.rows[0]?.id ?? ""), String(demoted.rows[0]?.id ?? "")] },
    };
  });
}
