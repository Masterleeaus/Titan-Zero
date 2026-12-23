// Two-step login flow (#471 phase 4): every decision the two-step routes make, with the outside world passed
// in. The routes in ./two-step-routes.ts only turn a FlowResult into an HTTP response, so the same code runs
// in the app, in tests/routes/two-step-flow.test.mjs (in-memory store) and in the real-Postgres test.
//
// Rules: ./two-step.ts. Storage: ./two-step-store.ts. Policy write-up: docs/TWO_STEP_LOGIN.md.
// No express, drizzle or bcrypt imports here.

import type { QueryClient } from "./company-membership-store.ts";
import {
  challengeExpiry,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  hashChallengeToken,
  issueChallengeToken,
  looksLikeChallengeToken,
  normaliseBackupCode,
  normaliseTotpCode,
  otpauthUri,
  refreshAllowed,
  twoStepRequirement,
  verifyTotp,
  CHALLENGE_TTL_SECONDS,
} from "./two-step.ts";
import * as realStore from "./two-step-store.ts";
import type { TwoStepRecord } from "./two-step-store.ts";

export type TwoStepStore = Pick<
  typeof realStore,
  | "getTwoStep"
  | "startSetup"
  | "confirmSetup"
  | "replaceBackupCodes"
  | "recordUsedStep"
  | "useBackupCode"
  | "remainingBackupCodes"
  | "createChallenge"
  | "takeChallengeAttempt"
  | "finishChallenge"
>;

export interface FlowUser {
  id: string;
  email: string;
  role: string;
  isActive?: boolean | null;
}

export interface TwoStepAuditEvent {
  action:
    | "user.two_step_on"
    | "user.two_step_backup_code_used"
    | "user.two_step_break_glass"
    | "user.two_step_admin_closed";
  userId: string;
  metadata?: Record<string, unknown>;
}

export interface TwoStepFlowDeps {
  withClient<T>(work: (client: QueryClient) => Promise<T>): Promise<T>;
  store?: TwoStepStore;
  getUser(id: string): Promise<FlowUser | undefined>;
  issueSession(user: FlowUser): Promise<Record<string, unknown>>;
  audit(event: TwoStepAuditEvent): void;
  log(level: "info" | "warn" | "error", message: string): void;
  /** True when CREDENTIAL_ENCRYPTION_KEY is set and valid. */
  configured(): boolean;
  /** Optional safe operator diagnosis, without key contents. */
  keyStatus?(): "valid" | "missing" | "malformed";
  /** True while TWO_STEP_ADMIN_BREAK_GLASS_UNTIL is valid (see breakGlassActive). */
  breakGlass(): boolean;
  encrypt(plain: string): string;
  decrypt(stored: string): string;
  now(): Date;
}

export interface FlowResult {
  status: number;
  body: Record<string, unknown>;
}

export const NOT_CONFIGURED = { error: "Two-step login is not set up on this server", code: "TWO_STEP_NOT_CONFIGURED" };
export const BAD_CODE = { error: "That code didn't work. Check your authenticator app and try again.", code: "TWO_STEP_BAD_CODE" };
export const BAD_CHALLENGE = { error: "This sign-in has expired. Please sign in again.", code: "TWO_STEP_CHALLENGE_INVALID" };
export const SUSPENDED = { error: "Your account has been suspended. Please contact support for assistance.", code: "ACCOUNT_SUSPENDED" };
export const ADMIN_CLOSED = {
  error: "Admin sign-in is closed because two-step login is not working on this server. Ask the operator to fix CREDENTIAL_ENCRYPTION_KEY.",
  code: "TWO_STEP_UNAVAILABLE",
};
export const SETUP_UNAVAILABLE = {
  error: "Your pending authenticator setup cannot be read. Ask the operator to restore the original encryption key, or start a new setup after recovering the server configuration.",
  code: "TWO_STEP_SETUP_UNAVAILABLE",
};
export const CODES_UNAVAILABLE = {
  error: "Authenticator codes can't be checked on this server right now. Use one of your backup codes instead.",
  code: "TWO_STEP_CODES_UNAVAILABLE",
};

const ok = (body: Record<string, unknown>): FlowResult => ({ status: 200, body });
const fail = (status: number, body: Record<string, unknown>): FlowResult => ({ status, body });
const storeOf = (deps: TwoStepFlowDeps): TwoStepStore => deps.store ?? realStore;

/**
 * Called by password login after the password and the suspended check pass. The result is the whole
 * response: a session only when no second step is needed, a challenge token when one is, or a refusal.
 */
export async function passwordLoginStep(deps: TwoStepFlowDeps, user: FlowUser): Promise<FlowResult> {
  const store = storeOf(deps);
  const configured = deps.configured();
  const decision = await deps.withClient(async (client) => {
    const record = await store.getTwoStep(client, user.id);
    const mode = twoStepRequirement({
      platformRole: user.role,
      enabled: record?.enabled === true,
      configured,
      breakGlass: deps.breakGlass(),
    });
    if (mode !== "verify" && mode !== "enrol") return { mode } as const;
    const { token, hash } = issueChallengeToken();
    await store.createChallenge(client, { userId: user.id, tokenHash: hash, purpose: mode, expiresAt: challengeExpiry(deps.now()) });
    return { mode, token } as const;
  });

  if (decision.mode === "closed") {
    const status = deps.keyStatus?.() ?? "missing_or_malformed";
    deps.audit({ action: "user.two_step_admin_closed", userId: user.id, metadata: { reason: `encryption_key_${status}` } });
    deps.log("error", `Platform admin ${user.id} refused sign-in: CREDENTIAL_ENCRYPTION_KEY is ${status}; no session issued`);
    return fail(403, ADMIN_CLOSED);
  }
  if (decision.mode === "break_glass") {
    const status = deps.keyStatus?.() ?? "missing_or_malformed";
    deps.audit({ action: "user.two_step_break_glass", userId: user.id, metadata: { reason: `encryption_key_${status}` } });
    deps.log("warn", `Platform admin ${user.id} signed in under two-step break-glass (CREDENTIAL_ENCRYPTION_KEY is ${status})`);
    return ok(await deps.issueSession(user));
  }
  if (decision.mode === "none") return ok(await deps.issueSession(user));
  return ok({ twoStepRequired: true, mode: decision.mode, challengeToken: decision.token, expiresIn: CHALLENGE_TTL_SECONDS });
}

/** Whether /api/auth/refresh may mint a new access token for this user. */
export async function refreshStep(deps: TwoStepFlowDeps, user: FlowUser): Promise<boolean> {
  if (user.role !== "admin") return true;
  const record = await deps.withClient((client) => storeOf(deps).getTwoStep(client, user.id));
  return refreshAllowed({ platformRole: user.role, enabled: record?.enabled === true, configured: deps.configured(), breakGlass: deps.breakGlass() });
}

export type SecondFactor = "totp" | "backup" | "unavailable" | null;

/**
 * Checks a 6-digit code or a backup code for an account with two-step on, and uses it up.
 * "unavailable": a 6-digit code was given but the stored secret cannot be read (key missing or changed).
 * Backup codes are stored as hashes, so they keep working then.
 */
export async function checkSecondFactor(
  deps: TwoStepFlowDeps,
  client: QueryClient,
  userId: string,
  record: TwoStepRecord,
  code: unknown,
): Promise<SecondFactor> {
  const store = storeOf(deps);
  const totp = normaliseTotpCode(code);
  if (totp) {
    let secret: string;
    try {
      secret = deps.decrypt(record.secretEncrypted);
    } catch {
      deps.log("error", `Two-step secret for user ${userId} cannot be decrypted (CREDENTIAL_ENCRYPTION_KEY missing or changed)`);
      return "unavailable";
    }
    const step = verifyTotp({ secret, code: totp, now: deps.now(), lastUsedStep: record.lastUsedStep });
    if (step === null) return null;
    return (await store.recordUsedStep(client, userId, step)) ? "totp" : null;
  }
  const backup = normaliseBackupCode(code);
  if (backup) return (await store.useBackupCode(client, userId, hashBackupCode(backup))) ? "backup" : null;
  return null;
}

/** Ends a challenge and issues the session, unless the account was suspended or removed meanwhile. */
async function finishSignIn(
  deps: TwoStepFlowDeps,
  userId: string,
  challengeId: string,
  extra: Record<string, unknown> = {},
): Promise<FlowResult> {
  const store = storeOf(deps);
  const user = await deps.getUser(userId);
  const finished = await deps.withClient((client) => store.finishChallenge(client, challengeId));
  if (!user || !finished) return fail(401, BAD_CHALLENGE);
  if (user.isActive === false) return fail(403, SUSPENDED);
  return ok({ ...(await deps.issueSession(user)), ...extra });
}

export async function verifyStep(deps: TwoStepFlowDeps, input: { challengeToken: unknown; code: unknown }): Promise<FlowResult> {
  const store = storeOf(deps);
  if (!looksLikeChallengeToken(input.challengeToken)) return fail(401, BAD_CHALLENGE);
  const token = input.challengeToken;
  const outcome = await deps.withClient(async (client) => {
    const attempt = await store.takeChallengeAttempt(client, hashChallengeToken(token));
    if (!attempt || attempt.purpose !== "verify") return { kind: "challenge" as const };
    const record = await store.getTwoStep(client, attempt.userId);
    if (!record?.enabled) return { kind: "challenge" as const };
    const used = await checkSecondFactor(deps, client, attempt.userId, record, input.code);
    if (used === "unavailable") return { kind: "unavailable" as const };
    if (!used) return { kind: "code" as const };
    const backupLeft = used === "backup" ? await store.remainingBackupCodes(client, attempt.userId) : undefined;
    return { kind: "ok" as const, attempt, used, backupLeft };
  });
  if (outcome.kind === "challenge") return fail(401, BAD_CHALLENGE);
  if (outcome.kind === "unavailable") return fail(503, CODES_UNAVAILABLE);
  if (outcome.kind === "code") return fail(401, BAD_CODE);
  if (outcome.used === "backup") {
    deps.audit({ action: "user.two_step_backup_code_used", userId: outcome.attempt.userId, metadata: { backupCodesLeft: outcome.backupLeft } });
  }
  return finishSignIn(deps, outcome.attempt.userId, outcome.attempt.id, outcome.backupLeft === undefined ? {} : { backupCodesLeft: outcome.backupLeft });
}

export async function enrolStartStep(deps: TwoStepFlowDeps, input: { challengeToken: unknown }): Promise<FlowResult> {
  const store = storeOf(deps);
  if (!deps.configured()) return fail(503, NOT_CONFIGURED);
  if (!looksLikeChallengeToken(input.challengeToken)) return fail(401, BAD_CHALLENGE);
  const token = input.challengeToken;
  const result = await deps.withClient(async (client) => {
    const attempt = await store.takeChallengeAttempt(client, hashChallengeToken(token));
    if (!attempt || attempt.purpose !== "enrol") return null;
    const user = await deps.getUser(attempt.userId);
    if (!user || user.isActive === false) return null;
    const secret = generateTotpSecret();
    if ((await store.startSetup(client, user.id, deps.encrypt(secret))) !== "started") return null;
    return { secret, otpauthUrl: otpauthUri(user.email, secret) };
  });
  return result ? ok(result) : fail(401, BAD_CHALLENGE);
}

export async function enrolFinishStep(deps: TwoStepFlowDeps, input: { challengeToken: unknown; code: unknown }): Promise<FlowResult> {
  const store = storeOf(deps);
  if (!deps.configured()) return fail(503, NOT_CONFIGURED);
  if (!looksLikeChallengeToken(input.challengeToken)) return fail(401, BAD_CHALLENGE);
  const token = input.challengeToken;
  const outcome = await deps.withClient(async (client) => {
    const attempt = await store.takeChallengeAttempt(client, hashChallengeToken(token));
    if (!attempt || attempt.purpose !== "enrol") return { kind: "challenge" as const };
    const record = await store.getTwoStep(client, attempt.userId);
    if (!record || record.enabled) return { kind: "challenge" as const };
    let secret: string;
    try {
      secret = deps.decrypt(record.secretEncrypted);
    } catch {
      deps.log("error", `Pending two-step setup for user ${attempt.userId} cannot be decrypted; no session issued`);
      return { kind: "unavailable" as const };
    }
    const step = verifyTotp({ secret, code: input.code, now: deps.now() });
    if (step === null) return { kind: "code" as const };
    const backup = generateBackupCodes();
    if ((await store.confirmSetup(client, attempt.userId, step, backup.hashes)) !== "enabled") return { kind: "challenge" as const };
    return { kind: "ok" as const, attempt, backupCodes: backup.codes };
  });
  if (outcome.kind === "challenge") return fail(401, BAD_CHALLENGE);
  if (outcome.kind === "unavailable") return fail(503, SETUP_UNAVAILABLE);
  if (outcome.kind === "code") return fail(401, BAD_CODE);
  deps.audit({ action: "user.two_step_on", userId: outcome.attempt.userId, metadata: { at: "sign_in" } });
  deps.log("info", `User ${outcome.attempt.userId} turned on two-step login at sign-in`);
  // The backup codes are in this one response and nowhere else: only their hashes are stored.
  return finishSignIn(deps, outcome.attempt.userId, outcome.attempt.id, { backupCodes: outcome.backupCodes });
}

/** Settings status. Never contains backup codes, only how many are left. */
export async function statusStep(deps: TwoStepFlowDeps, user: { id: string; role: string }): Promise<FlowResult> {
  const store = storeOf(deps);
  return ok(
    await deps.withClient(async (client) => {
      const record = await store.getTwoStep(client, user.id);
      const enabled = record?.enabled === true;
      return {
        enabled,
        required: user.role === "admin",
        available: deps.configured(),
        backupCodesLeft: enabled ? await store.remainingBackupCodes(client, user.id) : 0,
      };
    }),
  );
}

export async function setupStep(deps: TwoStepFlowDeps, user: FlowUser): Promise<FlowResult> {
  if (!deps.configured()) return fail(503, NOT_CONFIGURED);
  const secret = generateTotpSecret();
  const started = await deps.withClient((client) => storeOf(deps).startSetup(client, user.id, deps.encrypt(secret)));
  if (started === "already_enabled") return fail(409, { error: "Two-step login is already on", code: "TWO_STEP_ALREADY_ON" });
  return ok({ secret, otpauthUrl: otpauthUri(user.email, secret) });
}

export async function enableStep(deps: TwoStepFlowDeps, userId: string, code: unknown): Promise<FlowResult> {
  const store = storeOf(deps);
  if (!deps.configured()) return fail(503, NOT_CONFIGURED);
  const outcome = await deps.withClient(async (client) => {
    const record = await store.getTwoStep(client, userId);
    if (!record || record.enabled) return { kind: "not_pending" as const };
    let secret: string;
    try {
      secret = deps.decrypt(record.secretEncrypted);
    } catch {
      deps.log("error", `Pending two-step setup for user ${userId} cannot be decrypted; not enabled`);
      return { kind: "unavailable" as const };
    }
    const step = verifyTotp({ secret, code, now: deps.now() });
    if (step === null) return { kind: "code" as const };
    const backup = generateBackupCodes();
    if ((await store.confirmSetup(client, userId, step, backup.hashes)) !== "enabled") return { kind: "not_pending" as const };
    return { kind: "ok" as const, backupCodes: backup.codes };
  });
  if (outcome.kind === "not_pending") return fail(409, { error: "Start two-step setup first", code: "TWO_STEP_NOT_PENDING" });
  if (outcome.kind === "unavailable") return fail(503, SETUP_UNAVAILABLE);
  if (outcome.kind === "code") return fail(400, BAD_CODE);
  deps.audit({ action: "user.two_step_on", userId, metadata: { at: "settings" } });
  deps.log("info", `User ${userId} turned on two-step login`);
  return ok({ success: true, backupCodes: outcome.backupCodes });
}

export async function regenerateBackupCodesStep(deps: TwoStepFlowDeps, userId: string, code: unknown): Promise<FlowResult> {
  const store = storeOf(deps);
  const outcome = await deps.withClient(async (client) => {
    const record = await store.getTwoStep(client, userId);
    if (!record?.enabled) return { kind: "off" as const };
    const used = await checkSecondFactor(deps, client, userId, record, code);
    if (used === "unavailable") return { kind: "unavailable" as const };
    if (!used) return { kind: "code" as const };
    const backup = generateBackupCodes();
    if ((await store.replaceBackupCodes(client, userId, backup.hashes)) !== "replaced") return { kind: "off" as const };
    return { kind: "ok" as const, backupCodes: backup.codes };
  });
  if (outcome.kind === "off") return fail(409, { error: "Two-step login is off", code: "TWO_STEP_OFF" });
  if (outcome.kind === "unavailable") return fail(503, CODES_UNAVAILABLE);
  if (outcome.kind === "code") return fail(400, BAD_CODE);
  return ok({ success: true, backupCodes: outcome.backupCodes });
}
