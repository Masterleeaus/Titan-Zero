// Two-step login routes (#471 phase 4). Rules: ./two-step.ts. Storage: ./two-step-store.ts.
// Tables: migrations/0042_user_two_step.sql.
//
// After a correct password (POST /api/auth/login), finishPasswordLogin decides whether a session is
// issued straight away or the response carries a challenge token instead:
// - POST /api/auth/two-step/verify         challenge + 6-digit code or a backup code -> session.
// - POST /api/auth/two-step/enrol/start    challenge (platform admin without two-step) -> secret and link.
// - POST /api/auth/two-step/enrol/finish   challenge + first code -> backup codes and session.
// Signed-in account settings:
// - GET  /api/auth/two-step                status: on or off, required or not, backup codes left.
// - POST /api/auth/two-step/setup          start: a new secret and otpauth link.
// - POST /api/auth/two-step/enable         first code -> on, returns backup codes.
// - POST /api/auth/two-step/backup-codes   current code -> new backup codes (old ones stop working).
// - POST /api/auth/two-step/disable        password + current code -> off. Refused for platform admins.
//
// Every decision lives in ./two-step-flow.ts; these handlers only read the request and send the FlowResult.
// Policy, break-glass and recovery: docs/TWO_STEP_LOGIN.md.

import { Router, Request, Response } from "express";
import bcrypt from "bcrypt";
import type { User } from "@shared/schema";
import { logger } from "../utils/logger";
import { logAuditEvent } from "../services/audit-log";
import { credentialKeyStatus, decryptCredentialValue, encryptCredentialValue } from "../utils/credential-crypto";
import { RouteContext, AuthRequest } from "./common";
import { issueLoginSession } from "./auth-session";
import type { QueryClient } from "./company-membership-store";
import { breakGlassActive, disableRefusal, BREAK_GLASS_ENV } from "./two-step";
import { disableTwoStep, getTwoStep } from "./two-step-store";
import {
  checkSecondFactor,
  enableStep,
  enrolFinishStep,
  enrolStartStep,
  passwordLoginStep,
  refreshStep,
  regenerateBackupCodesStep,
  setupStep,
  statusStep,
  verifyStep,
  BAD_CODE,
  CODES_UNAVAILABLE,
  type FlowResult,
  type TwoStepFlowDeps,
} from "./two-step-flow";

export function twoStepConfigured(): boolean {
  return credentialKeyStatus() === "valid";
}

type Db = RouteContext["db"];

// Auth tables are per user, not per company, so these queries run on a plain pool client from the
// app's db handle (the same access the rest of the sign-in code has), not inside withTenant().
async function withClient<T>(db: Db, work: (client: QueryClient) => Promise<T>): Promise<T> {
  const client = await db.$client.connect();
  try {
    return await work(client as unknown as QueryClient);
  } finally {
    client.release();
  }
}

/** The real outside world for ./two-step-flow.ts. `req` and `res` are only used to issue a session. */
export function twoStepDeps(ctx: Pick<RouteContext, "db" | "storage" | "credentials">, req: Request, res: Response): TwoStepFlowDeps {
  return {
    withClient: (work) => withClient(ctx.db, work),
    getUser: (id) => ctx.storage.getUser(id),
    issueSession: async (user) => ({ ...(await issueLoginSession(ctx, req, res, user as User)) }),
    audit: (event) => void logAuditEvent({ action: event.action, userId: event.userId, ipAddress: req.ip, metadata: event.metadata }),
    log: (level, message) => logger[level](message, undefined, "Auth"),
    configured: twoStepConfigured,
    keyStatus: credentialKeyStatus,
    breakGlass: () => breakGlassActive(process.env[BREAK_GLASS_ENV], new Date()),
    encrypt: (plain) => encryptCredentialValue(plain),
    decrypt: (stored) => decryptCredentialValue(stored),
    now: () => new Date(),
  };
}

function send(res: Response, result: FlowResult) {
  return res.status(result.status).json(result.body);
}

/** Called by password login after the password and the suspended check pass; sends the whole response. */
export async function finishPasswordLogin(ctx: RouteContext, req: Request, res: Response, user: User) {
  return send(res, await passwordLoginStep(twoStepDeps(ctx, req, res), user));
}

/** Called by /api/auth/refresh: false means the user must sign in again and finish two-step first. */
export async function twoStepAllowsRefresh(ctx: RouteContext, req: Request, res: Response, user: User): Promise<boolean> {
  return refreshStep(twoStepDeps(ctx, req, res), user);
}

export function registerTwoStepRoutes(router: Router, ctx: RouteContext): void {
  const { db, storage, authenticateToken, strictRateLimiter } = ctx;

  const handle =
    (label: string, run: (deps: TwoStepFlowDeps, req: AuthRequest) => Promise<FlowResult>) =>
    async (req: AuthRequest, res: Response) => {
      try {
        send(res, await run(twoStepDeps(ctx, req, res), req));
      } catch (error) {
        logger.error(`Two-step ${label} error`, error, "Auth");
        res.status(500).json({ error: "Two-step login could not finish. Please try again." });
      }
    };

  // Before sign-in: the challenge token from /api/auth/login is the only credential.
  router.post("/api/auth/two-step/verify", strictRateLimiter, handle("verify", (deps, req) =>
    verifyStep(deps, { challengeToken: req.body?.challengeToken, code: req.body?.code })));
  router.post("/api/auth/two-step/enrol/start", strictRateLimiter, handle("enrol start", (deps, req) =>
    enrolStartStep(deps, { challengeToken: req.body?.challengeToken })));
  router.post("/api/auth/two-step/enrol/finish", strictRateLimiter, handle("enrol finish", (deps, req) =>
    enrolFinishStep(deps, { challengeToken: req.body?.challengeToken, code: req.body?.code })));

  // Signed in: account settings.
  router.get("/api/auth/two-step", authenticateToken, handle("status", (deps, req) =>
    statusStep(deps, { id: req.userId!, role: String(req.userRole ?? "") })));
  router.post("/api/auth/two-step/setup", authenticateToken, strictRateLimiter, handle("setup", async (deps, req) => {
    const user = await storage.getUser(req.userId!);
    return user ? setupStep(deps, user) : { status: 401, body: { error: "User not found" } };
  }));
  router.post("/api/auth/two-step/enable", authenticateToken, strictRateLimiter, handle("enable", (deps, req) =>
    enableStep(deps, req.userId!, req.body?.code)));
  router.post("/api/auth/two-step/backup-codes", authenticateToken, strictRateLimiter, handle("backup codes", (deps, req) =>
    regenerateBackupCodesStep(deps, req.userId!, req.body?.code)));

  router.post("/api/auth/two-step/disable", authenticateToken, strictRateLimiter, handle("disable", async (deps, req) => {
    const refusal = disableRefusal(req.userRole);
    if (refusal) return { status: 403, body: { error: refusal, code: "TWO_STEP_REQUIRED" } };
    const user = await storage.getUser(req.userId!);
    if (!user) return { status: 401, body: { error: "User not found" } };
    const password = req.body?.password;
    const passwordHash = await ctx.credentials.getPasswordHash(user.id);
    if (typeof password !== "string" || !passwordHash || !(await bcrypt.compare(password, passwordHash))) {
      return { status: 400, body: { error: "Your password is not right", code: "TWO_STEP_BAD_PASSWORD" } };
    }
    const outcome = await withClient(db, async (client) => {
      const record = await getTwoStep(client, user.id);
      if (!record) return "off" as const;
      if (record.enabled) {
        const used = await checkSecondFactor(deps, client, user.id, record, req.body?.code);
        if (used === "unavailable") return "unavailable" as const;
        if (!used) return "code" as const;
      }
      await disableTwoStep(client, user.id);
      return "done" as const;
    });
    if (outcome === "unavailable") return { status: 503, body: CODES_UNAVAILABLE };
    if (outcome === "code") return { status: 400, body: BAD_CODE };
    if (outcome === "done") {
      void logAuditEvent({ action: "user.two_step_off", userId: user.id, ipAddress: req.ip });
      logger.info(`User ${user.id} turned off two-step login`, undefined, "Auth");
    }
    return { status: 200, body: { success: true } };
  }));
}
