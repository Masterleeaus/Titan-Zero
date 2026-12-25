// Company invitations (#471 phase 3). Rules: ./company-invitations.ts. Table: migrations/0041.
// - POST   /api/company/invitations      owner or admin of the active company invites by email.
// - GET    /api/company/invitations      owner or admin lists open invitations (no tokens).
// - DELETE /api/company/invitations/:id  owner or admin cancels one.
// - POST   /api/invitations/accept       a signed-in user whose email matches accepts.
// - PUT    /api/admin/companies/:companyId/members/:userId/role  a platform admin sets an existing member's role.
//          This is how owners are named: migration 0041 makes every existing membership a member.
//          The company's last owner cannot be demoted (409 LAST_OWNER).
// - POST   /api/admin/companies/:companyId/transfer-ownership  a platform admin hands ownership from the
//          current owner to another member in one transaction; the old owner becomes admin.
// Every route needs a signed-in user. There is no public invitation route.
// All invitation and membership SQL lives in ./company-membership-store.ts and runs on a dedicated client,
// scoped to the company passed in (the caller's active company for the /api/company routes).

import { Router, Response } from "express";
import { sql } from "drizzle-orm";
import { RouteContext, AuthRequest } from "./common";
import { logger } from "../utils/logger";
import { normaliseCompanyId } from "./active-company";
import { logAuditEvent } from "../services/audit-log";
import {
  acceptInvitationAtomically,
  cancelInvitation,
  createInvitation,
  listOpenInvitations,
  setCompanyRoleAudited,
  transferCompanyOwnership,
  type QueryClient,
} from "./company-membership-store";
import {
  acceptDecision,
  canManageInvitations,
  escapeHtml,
  hashInvitationToken,
  invitationExpiry,
  invitationUrl,
  inviteRefusal,
  issueInvitationToken,
  looksLikeInvitationToken,
  normaliseEmail,
  roleChangeRefusal,
  INVITATION_TTL_DAYS,
} from "./company-invitations";

type Db = RouteContext["db"];

function rows<T>(result: unknown): T[] {
  return ((result as { rows?: T[] })?.rows ?? []) as T[];
}

export async function companyRole(db: Db, userId: string, companyId: string): Promise<string | null> {
  const result = await db.execute(sql`
    SELECT role FROM user_company_memberships
    WHERE user_id = ${userId} AND company_id = ${companyId}::uuid
    LIMIT 1`);
  return rows<{ role: string }>(result)[0]?.role ?? null;
}

async function companyName(db: Db, companyId: string): Promise<string | null> {
  const result = await db.execute(sql`SELECT name FROM companies WHERE id = ${companyId}::uuid LIMIT 1`);
  return rows<{ name: string }>(result)[0]?.name ?? null;
}

function invitationEmailHtml(params: { companyName: string; inviterName: string; role: string; url: string }): string {
  const company = escapeHtml(params.companyName);
  const inviter = escapeHtml(params.inviterName);
  const role = escapeHtml(params.role);
  const url = escapeHtml(params.url);
  return `<p>${inviter} has invited you to join <strong>${company}</strong> as ${role === "admin" ? "an admin" : "a member"}.</p>
<p><a href="${url}">Accept the invitation</a></p>
<p>Sign in, or create an account, with this email address to accept. The link works once and expires in ${INVITATION_TTL_DAYS} days.</p>
<p>If you weren't expecting this, you can ignore this email.</p>`;
}

async function withClient<T>(db: Db, work: (client: QueryClient) => Promise<T>): Promise<T> {
  const client = await db.$client.connect();
  try {
    return await work(client as unknown as QueryClient);
  } finally {
    client.release();
  }
}

export function registerCompanyInvitationRoutes(router: Router, ctx: RouteContext): void {
  const { db, storage, authenticateToken, requireRole, strictRateLimiter, emailService } = ctx;

  async function managerContext(req: AuthRequest, res: Response) {
    const companyId = normaliseCompanyId(req.user?.companyId);
    if (!companyId) {
      res.status(400).json({ error: "Choose a company first", code: "NO_ACTIVE_COMPANY" });
      return null;
    }
    const role = await companyRole(db, req.userId!, companyId);
    if (!canManageInvitations(role)) {
      res.status(403).json({ error: "Only an owner or admin can manage invitations", code: "NOT_ALLOWED" });
      return null;
    }
    return { companyId, role: role! };
  }

  router.post("/api/company/invitations", authenticateToken, strictRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const manager = await managerContext(req, res);
      if (!manager) return;

      const email = normaliseEmail(req.body?.email);
      if (!email) return res.status(400).json({ error: "Enter a valid email address" });
      const role = typeof req.body?.role === "string" ? req.body.role : "member";
      const refusal = inviteRefusal(manager.role, role);
      if (refusal) return res.status(403).json({ error: refusal, code: "NOT_ALLOWED" });

      const existing = await storage.getUserByEmail(email);
      if (existing && (await companyRole(db, existing.id, manager.companyId))) {
        return res.status(409).json({ error: "That person is already in this company", code: "ALREADY_MEMBER" });
      }

      // Sending again replaces the open invite for this email (same transaction), so only the newest link works.
      const { token, hash } = issueInvitationToken();
      const expiresAt = invitationExpiry(new Date());
      const { id } = await withClient(db, (client) =>
        createInvitation(client, { companyId: manager.companyId, email, role, tokenHash: hash, invitedBy: req.userId!, expiresAt }),
      );

      const url = invitationUrl(process.env.APP_URL || "", token);
      const inviter = await storage.getUser(req.userId!);
      const name = (await companyName(db, manager.companyId)) || "your team";
      let emailSent = false;
      try {
        const sent = await emailService.sendEmail(
          email,
          `You're invited to join ${name}`,
          invitationEmailHtml({ companyName: name, inviterName: inviter?.name || "Someone", role, url }),
        );
        emailSent = Boolean(sent?.success);
      } catch (error) {
        logger.warn("Invitation email not sent", error instanceof Error ? error.message : error, "Auth");
      }

      logger.info(`Invitation created for company ${manager.companyId}`, undefined, "Auth");
      // The link is returned once so the inviter can share it when email is not set up.
      res.status(201).json({ id, email, role, expiresAt, inviteUrl: url, emailSent });
    } catch (error) {
      logger.error("Create invitation error", error, "Auth");
      res.status(500).json({ error: "Could not create the invitation" });
    }
  });

  router.get("/api/company/invitations", authenticateToken, async (req: AuthRequest, res: Response) => {
    try {
      const manager = await managerContext(req, res);
      if (!manager) return;
      const invitations = await withClient(db, (client) => listOpenInvitations(client, manager.companyId));
      res.json({ invitations });
    } catch (error) {
      logger.error("List invitations error", error, "Auth");
      res.status(500).json({ error: "Could not load invitations" });
    }
  });

  router.delete("/api/company/invitations/:id", authenticateToken, async (req: AuthRequest, res: Response) => {
    try {
      const manager = await managerContext(req, res);
      if (!manager) return;
      const id = String(req.params.id || "");
      if (!normaliseCompanyId(id)) return res.status(400).json({ error: "Unknown invitation" });
      const cancelled = await withClient(db, (client) => cancelInvitation(client, { companyId: manager.companyId, invitationId: id }));
      if (!cancelled) return res.status(404).json({ error: "Unknown invitation" });
      res.json({ success: true });
    } catch (error) {
      logger.error("Cancel invitation error", error, "Auth");
      res.status(500).json({ error: "Could not cancel the invitation" });
    }
  });

  router.post("/api/invitations/accept", authenticateToken, strictRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const token = req.body?.token;
      if (typeof req.userId !== "string" || !req.userId || req.userId.length > 255) return res.status(401).json({ error: "Authentication required" });
      const user = await storage.getUser(req.userId);
      if (!user || user.id !== req.userId) return res.status(401).json({ error: "User not found" });
      if (user.isActive !== true || user.isDeleted !== false) return res.status(403).json({ error: "Invitation acceptance unavailable", code: "INVITATION_ACTOR_UNAVAILABLE" });

      const found = looksLikeInvitationToken(token)
        ? rows<{
            id: string; companyId: string; email: string; role: string; tokenHash: string;
            expiresAt: Date; acceptedAt: Date | null; revokedAt: Date | null;
          }>(await db.execute(sql`
            SELECT id, company_id AS "companyId", email, role, token_hash AS "tokenHash",
                   expires_at AS "expiresAt", accepted_at AS "acceptedAt", revoked_at AS "revokedAt"
            FROM company_invitations WHERE token_hash = ${hashInvitationToken(token)} LIMIT 1`))[0]
        : undefined;

      const decision = acceptDecision({ invitation: found, presentedToken: token, userEmail: user.email, now: new Date() });
      if (decision.ok === false) return res.status(decision.status).json({ error: decision.error, code: decision.code });
      const invitation = found!;

      // Claim and join in one transaction: a failed insert leaves the invitation open. The claim also checks
      // the email again, so only the invited address can ever join.
      const outcome = await withClient(db, (client) =>
        acceptInvitationAtomically(client, { invitationId: invitation.id, userId: user.id, email: user.email }),
      );
      if (outcome.status === "actor_unavailable") return res.status(403).json({ error: "Invitation acceptance unavailable", code: "INVITATION_ACTOR_UNAVAILABLE" });
      if (outcome.status === "used") {
        return res.status(410).json({ error: "This invitation has already been used", code: "INVITATION_USED" });
      }

      logger.info(`User ${user.id} joined company ${invitation.companyId} by invitation`, undefined, "Auth");
      res.json({ success: true, companyId: outcome.companyId, role: outcome.role });
    } catch (error) {
      logger.error("Accept invitation error", error, "Auth");
      res.status(500).json({ error: "Could not accept the invitation" });
    }
  });

  router.put(
    "/api/admin/companies/:companyId/members/:userId/role",
    authenticateToken,
    requireRole("admin"),
    strictRateLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const refusal = roleChangeRefusal(req.userRole, req.body?.role);
        if (refusal) return res.status(refusal.startsWith("Only") ? 403 : 400).json({ error: refusal });
        const companyId = normaliseCompanyId(req.params.companyId);
        const userId = typeof req.params.userId === "string" ? req.params.userId.trim() : "";
        if (!companyId || !userId || userId.length > 255) {
          return res.status(400).json({ error: "A valid company and user are required" });
        }
        // Role change and its company_role_changes record commit together.
        const outcome = await withClient(db, (client) =>
          setCompanyRoleAudited(client, { actorUserId: req.userId!, companyId, targetUserId: userId, newRole: req.body.role }),
        );
        if (outcome.status === "not_member") {
          return res.status(404).json({ error: "That user is not a member of that company", code: "NOT_A_MEMBER" });
        }
        if (outcome.status === "last_owner") {
          return res.status(409).json({
            error: "This is the company's only owner. Make another member owner first, or transfer ownership.",
            code: "LAST_OWNER",
          });
        }
        void logAuditEvent({
          action: "admin.user_update",
          userId: req.userId,
          targetUserId: userId,
          resourceType: "company_membership",
          resourceId: companyId,
          ipAddress: req.ip,
          metadata: { change: "company_role", oldRole: outcome.oldRole, newRole: outcome.newRole, recordId: outcome.recordId },
        });
        logger.info(`Platform admin ${req.userId} set user ${userId} from ${outcome.oldRole} to ${outcome.newRole} in company ${companyId}`, undefined, "Auth");
        res.json({ success: true, companyId, userId, role: req.body.role });
      } catch (error) {
        logger.error("Set company role error", error, "Auth");
        res.status(500).json({ error: "Could not change the role" });
      }
    },
  );

  router.post(
    "/api/admin/companies/:companyId/transfer-ownership",
    authenticateToken,
    requireRole("admin"),
    strictRateLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        if (req.userRole !== "admin") return res.status(403).json({ error: "Only a platform admin can transfer ownership" });
        const companyId = normaliseCompanyId(req.params.companyId);
        const fromUserId = typeof req.body?.fromUserId === "string" ? req.body.fromUserId.trim() : "";
        const toUserId = typeof req.body?.toUserId === "string" ? req.body.toUserId.trim() : "";
        if (!companyId || !fromUserId || !toUserId || fromUserId.length > 255 || toUserId.length > 255) {
          return res.status(400).json({ error: "A valid company, current owner and new owner are required" });
        }
        const outcome = await withClient(db, (client) =>
          transferCompanyOwnership(client, { actorUserId: req.userId!, companyId, fromUserId, toUserId }),
        );
        if (outcome.status === "same_user") return res.status(400).json({ error: "Choose a different member as the new owner" });
        if (outcome.status === "not_member") {
          return res.status(404).json({ error: "Both people must be members of that company", code: "NOT_A_MEMBER" });
        }
        if (outcome.status === "not_owner") {
          return res.status(409).json({ error: "The current owner you named is not an owner of that company", code: "NOT_OWNER" });
        }
        void logAuditEvent({
          action: "admin.user_update",
          userId: req.userId,
          targetUserId: toUserId,
          resourceType: "company_membership",
          resourceId: companyId,
          ipAddress: req.ip,
          metadata: { change: "company_ownership_transfer", fromUserId, toUserId, recordIds: outcome.recordIds },
        });
        logger.info(`Platform admin ${req.userId} moved ownership of company ${companyId} from ${fromUserId} to ${toUserId}`, undefined, "Auth");
        res.json({ success: true, companyId, ownerUserId: toUserId, previousOwnerRole: "admin" });
      } catch (error) {
        logger.error("Transfer ownership error", error, "Auth");
        res.status(500).json({ error: "Could not transfer ownership" });
      }
    },
  );
}
