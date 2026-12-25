// Several companies per user (#471 phase 2).
// - GET  /api/auth/companies       lists the companies the signed-in user may act for.
// - POST /api/auth/switch-company  checks the membership on the server, then issues a new access token
//                                   and refresh token bound to that company.
// The rules live in ./active-company.ts. The browser never sets the company itself.

import { Router, Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { RouteContext, AuthRequest } from "./common";
import { users, userCompanyMemberships, companies } from "@shared/schema";
import type { CredentialStore } from "../auth/credential-store";
import { logger } from "../utils/logger";
import {
  createRefreshTokenData,
  hashRefreshToken,
  generateShortAccessToken,
  setRefreshTokenCookie,
  getRefreshTokenFromCookie,
  AUTH_CONSTANTS,
} from "../middleware/auth";
import {
  canUseCompany,
  chooseActiveCompany,
  membershipCompanyIds,
  normaliseCompanyId,
  refreshCompanyDecision,
  type MembershipRow,
} from "./active-company";
import { registerCompanyInvitationRoutes } from "./company-invitation-routes";

type Db = RouteContext["db"];

export async function loadMemberships(db: Db, userId: string): Promise<MembershipRow[]> {
  return db
    .select({
      companyId: userCompanyMemberships.companyId,
      role: userCompanyMemberships.role,
      createdAt: userCompanyMemberships.createdAt,
    })
    .from(userCompanyMemberships)
    .where(eq(userCompanyMemberships.userId, userId));
}

/** The company a new sign-in acts for. Keeps users.company_id (the last used) in step with it. */
export async function resolveLoginCompany(
  db: Db,
  user: { id: string; companyId?: string | null },
): Promise<string | null> {
  const memberships = await loadMemberships(db, user.id);
  const chosen = chooseActiveCompany({ memberships, lastUsed: user.companyId });
  if (chosen && chosen !== normaliseCompanyId(user.companyId)) {
    await db.update(users).set({ companyId: chosen }).where(eq(users.id, user.id));
  }
  return chosen;
}

/**
 * The company a refresh acts for, or { ok: false } when the user may no longer act for the company
 * the refresh token is bound to. A token from before this change is bound on first use.
 */
export async function resolveRefreshCompany(
  db: Db,
  user: { id: string; companyId?: string | null },
  token: { id: string; companyId?: string | null },
  credentials: Pick<CredentialStore, "setRefreshTokenCompany">,
): Promise<{ ok: true; companyId: string | null } | { ok: false }> {
  const memberships = await loadMemberships(db, user.id);
  const decision = refreshCompanyDecision({ memberships, lastUsed: user.companyId, tokenCompanyId: token.companyId });
  if (!decision.ok) return decision;
  if (decision.bindToken) {
    await credentials.setRefreshTokenCompany(token.id, decision.companyId);
  }
  return { ok: true, companyId: decision.companyId };
}

export function registerAuthCompanyRoutes(router: Router, ctx: RouteContext): void {
  const { db, credentials, storage, authenticateToken, strictRateLimiter } = ctx;

  // Always mounted in the production auth router, independently of the optional
  // internal demo module (which is excluded from release packages). No demo
  // dataset is certified isolated, so any enabled demo deployment holds the real
  // dashboard, including when that optional module failed to initialize.
  router.get("/api/auth/dashboard-mode", authenticateToken, (_req: AuthRequest, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    const configured = process.env.DEMO_MODE;
    if (configured === undefined || configured === "false") return res.json({ enabled: false });
    if (configured === "true") return res.json({ enabled: true });
    return res.status(503).json({ error: "Dashboard access mode unavailable" });
  });

  router.get("/api/auth/companies", authenticateToken, async (req: AuthRequest, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (typeof req.userId !== "string" || !req.userId) return res.status(401).json({ error: "Authentication required" });
      const user = await storage.getUser(req.userId);
      if (!user || user.id !== req.userId) return res.status(401).json({ error: "User not found" });
      if (user.isActive !== true || user.isDeleted !== false) return res.status(403).json({ error: "Company access unavailable" });

      const memberships = await loadMemberships(db, user.id);
      let ids = membershipCompanyIds(memberships);
      if (ids.length === 0) {
        const legacy = normaliseCompanyId(user.companyId);
        ids = legacy ? [legacy] : [];
      }

      const names = new Map<string, string>();
      if (ids.length > 0) {
        const rows = await db
          .select({ id: companies.id, name: companies.name })
          .from(companies)
          .where(inArray(companies.id, ids));
        for (const row of rows) names.set(String(row.id).toLowerCase(), row.name);
      }

      const roles = new Map<string, string>();
      for (const row of memberships) {
        const id = normaliseCompanyId(row.companyId);
        if (id && typeof row.role === "string") roles.set(id, row.role);
      }

      res.json({
        activeCompanyId: normaliseCompanyId(req.user?.companyId),
        companies: ids.map((id) => ({ id, name: names.get(id) ?? null, role: roles.get(id) ?? null })),
      });
    } catch (error) {
      logger.error("List companies error", error, "Auth");
      res.status(500).json({ error: "Could not load your companies" });
    }
  });

  router.post("/api/auth/switch-company", authenticateToken, strictRateLimiter, async (req: AuthRequest, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const companyId = normaliseCompanyId(req.body?.companyId);
      if (!companyId) return res.status(400).json({ error: "A valid company is required" });

      const user = await storage.getUser(req.userId!);
      if (!user) return res.status(401).json({ error: "User not found" });
      if (user.isActive === false) {
        return res.status(403).json({ error: "Your account has been suspended", code: "ACCOUNT_SUSPENDED" });
      }

      const memberships = await loadMemberships(db, user.id);
      if (!canUseCompany({ memberships, lastUsed: user.companyId, companyId })) {
        logger.warn(`Switch company refused: user ${user.id} is not a member of ${companyId}`, undefined, "Auth");
        return res.status(403).json({ error: "You are not a member of that company", code: "NOT_A_MEMBER" });
      }

      // End the refresh token this browser holds, then issue one bound to the new company.
      const current = getRefreshTokenFromCookie(req);
      if (current) {
        await credentials.invalidateRefreshTokenByHash(hashRefreshToken(current), user.id);
      }

      const userAgent = req.headers["user-agent"] || undefined;
      const ipAddress = req.ip || req.socket.remoteAddress || undefined;
      const refreshTokenData = createRefreshTokenData(user.id, userAgent, ipAddress);
      await credentials.createRefreshToken({
        userId: user.id,
        token: refreshTokenData.hashedToken,
        expiresAt: refreshTokenData.expiresAt,
        userAgent: refreshTokenData.userAgent,
        ipAddress: refreshTokenData.ipAddress,
        lastUsedAt: new Date(),
        companyId,
      });

      if (companyId !== normaliseCompanyId(user.companyId)) {
        await db.update(users).set({ companyId }).where(eq(users.id, user.id));
      }

      setRefreshTokenCookie(res, refreshTokenData.token);
      logger.info(`User ${user.id} switched company`, undefined, "Auth");

      res.json({
        token: generateShortAccessToken(user.id, user.role, companyId),
        expiresIn: AUTH_CONSTANTS.ACCESS_TOKEN_EXPIRY_MINUTES * 60,
        companyId,
      });
    } catch (error) {
      logger.error("Switch company error", error, "Auth");
      res.status(500).json({ error: "Could not switch company" });
    }
  });

  registerCompanyInvitationRoutes(router, ctx);
}
