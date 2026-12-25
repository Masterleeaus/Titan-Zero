/**
 * Two-step sign-in hand-off (#471 phase 4).
 * When /api/auth/login answers with twoStepRequired, the challenge is kept for this tab only and the
 * person goes to /two-step to enter a code (or, for a platform admin without two-step, to set it up).
 * The challenge token never goes in the address bar.
 */
import { AuthUnavailableError, withAuthDeadline } from "./auth-transport.ts";
import type { NativeLoginSnapshot, StoredUser } from "./auth-storage";
import { continueFrontDeskIntent, frontDeskIntentDestination } from "./plugin-billing-intent.ts";

const CHALLENGE_TTL_SECONDS = 300;
const challengeTokenValid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export const TWO_STEP_KEY = "twoStepChallenge";

export interface TwoStepChallenge {
  twoStepRequired: true;
  mode: "verify" | "enrol";
  challengeToken: string;
  expiresIn: number;
}

export function isTwoStepChallenge(body: unknown): body is TwoStepChallenge {
  const b = body as Partial<TwoStepChallenge> | null;
  return !!b && b.twoStepRequired === true && (b.mode === "verify" || b.mode === "enrol") &&
    challengeTokenValid(b.challengeToken) && typeof b.expiresIn === "number" && Number.isFinite(b.expiresIn) &&
    b.expiresIn > 0 && b.expiresIn <= CHALLENGE_TTL_SECONDS;
}

export function startTwoStep(challenge: TwoStepChallenge): void {
  if (!isTwoStepChallenge(challenge)) throw new AuthUnavailableError("The sign-in response could not be verified. Please try again.");
  try {
    const value = JSON.stringify({ mode: challenge.mode, challengeToken: challenge.challengeToken, expiresAt: Date.now() + challenge.expiresIn * 1000 });
    sessionStorage.setItem(TWO_STEP_KEY, value);
    if (sessionStorage.getItem(TWO_STEP_KEY) !== value) throw new Error("Storage not persisted");
  } catch {
    throw new AuthUnavailableError("Your browser could not save the two-step sign-in. Enable session storage and try again.");
  }
  window.location.href = continueFrontDeskIntent("/two-step", window.location.search);
}

export function readTwoStep(): { mode: "verify" | "enrol"; challengeToken: string } | null {
  try {
    const raw = sessionStorage.getItem(TWO_STEP_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { mode?: string; challengeToken?: string; expiresAt?: number };
    if ((value.mode !== "verify" && value.mode !== "enrol") || !challengeTokenValid(value.challengeToken)) return null;
    if (typeof value.expiresAt !== "number" || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now() ||
        value.expiresAt > Date.now() + CHALLENGE_TTL_SECONDS * 1000) return null;
    return { mode: value.mode, challengeToken: value.challengeToken };
  } catch {
    return null;
  }
}

/** Unlike readTwoStep, null means known absence, never unreadable or malformed storage. */
export function readTwoStepTokenStrict(): string | null {
  try {
    const raw = sessionStorage.getItem(TWO_STEP_KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as { challengeToken?: unknown } | null;
    if (!challengeTokenValid(value?.challengeToken)) throw new Error("Invalid challenge");
    return value.challengeToken;
  } catch {
    throw new AuthUnavailableError("Your browser could not verify the current sign-in challenge. Please sign in again.");
  }
}

export function clearTwoStep(expectedToken?: string): boolean {
  try {
    if (expectedToken !== undefined) {
      const current = readTwoStepTokenStrict();
      if (current === null) return true;
      if (current !== expectedToken) return false;
    }
    sessionStorage.removeItem(TWO_STEP_KEY);
    return readTwoStepTokenStrict() === null;
  } catch { return false; }
}

/** Where to go after signing in: back to a pending invitation, else the admin or app home. */
export function afterSignInPath(role: string): string {
  try {
    const token = sessionStorage.getItem("pendingInviteToken");
    if (token && /^[0-9a-f]{64}$/.test(token)) return `/invite/${token}`;
  } catch {
    /* fall through */
  }
  return frontDeskIntentDestination(typeof window === "undefined" ? "" : window.location.search) ?? (role === "admin" || role === "super_admin" ? "/admin" : "/app");
}

/** Known server codes only. Never show arbitrary error bodies or provider/proxy messages. */
export function safeAuthErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("code" in body) || typeof body.code !== "string") return undefined;
  return ["TWO_STEP_UNAVAILABLE", "TWO_STEP_CHALLENGE_INVALID", "TWO_STEP_BAD_CODE", "ACCOUNT_SUSPENDED",
    "TWO_STEP_CODES_UNAVAILABLE", "TWO_STEP_SETUP_UNAVAILABLE", "TWO_STEP_NOT_CONFIGURED"].includes(body.code) ? body.code : undefined;
}

export function closedAdminMessage(status: number, code: string | undefined): string | undefined {
  return status === 403 && code === "TWO_STEP_UNAVAILABLE"
    ? "Admin sign-in is unavailable. Ask the server operator to restore the configured encryption key."
    : undefined;
}

export function twoStepFailure(status: number, body: unknown): { message: string; expired?: boolean } {
  const code = safeAuthErrorCode(body);
  if (status === 401 && code === "TWO_STEP_CHALLENGE_INVALID") return { expired: true, message: "This sign-in has expired. Please sign in again." };
  if (status === 401 && code === "TWO_STEP_BAD_CODE") return { message: "That code didn't work. Check your authenticator app and try again." };
  if (status === 403 && code === "ACCOUNT_SUSPENDED") return { message: "Your account has been suspended. Contact support." };
  if (status === 503 && code === "TWO_STEP_CODES_UNAVAILABLE") return { message: "Authenticator codes cannot be checked right now. Use one of your backup codes or ask the operator to restore the encryption key." };
  if (status === 503 && code === "TWO_STEP_SETUP_UNAVAILABLE") return { message: "Your pending authenticator setup cannot be read. Ask the server operator to restore the original encryption key, then sign in again." };
  if (status === 503 && code === "TWO_STEP_NOT_CONFIGURED") return { message: "Two-step sign-in is unavailable. Ask the server operator to check the encryption key." };
  if (status === 429) return { message: "Too many verification requests. Wait a moment before trying again." };
  return { message: "Two-step sign-in could not be completed. Please try again or sign in again." };
}

export interface TwoStepSession {
  token: string;
  user: StoredUser & { role: string };
  expiresIn: number;
  backupCodes?: string[];
  backupCodesLeft?: number;
}

export function verifiedTwoStepSession(body: unknown, enrolling = false): TwoStepSession {
  const s = body as Partial<TwoStepSession> | null;
  const id: unknown = s?.user?.id;
  const validId = (typeof id === "string" && id.length > 0) || (typeof id === "number" && Number.isFinite(id) && id > 0);
  const validBackupCodes = Array.isArray(s?.backupCodes) && s.backupCodes.length === 10 &&
    new Set(s.backupCodes).size === 10 && s.backupCodes.every(code => typeof code === "string" && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/.test(code));
  if (!s || (body as { twoStepRequired?: unknown }).twoStepRequired === true || typeof s.token !== "string" || !s.token || !validId || typeof s.user?.role !== "string" || !s.user.role ||
      typeof s.expiresIn !== "number" || !Number.isFinite(s.expiresIn) || s.expiresIn <= 0 ||
      (enrolling && !validBackupCodes) || (!enrolling && s.backupCodes !== undefined)) {
    throw new AuthUnavailableError("The two-step sign-in response could not be verified. Please sign in again.");
  }
  return s as TwoStepSession;
}

export function verifiedTwoStepSetup(body: unknown): { secret: string; otpauthUrl: string } {
  const value = body as { secret?: unknown; otpauthUrl?: unknown } | null;
  if (typeof value?.secret === "string" && /^[A-Z2-7]{32}$/.test(value.secret) && typeof value.otpauthUrl === "string") {
    try {
      const url = new URL(value.otpauthUrl);
      if (url.protocol === "otpauth:" && url.hostname === "totp" && !url.username && !url.password &&
          url.searchParams.getAll("secret").length === 1 && url.searchParams.get("secret") === value.secret) {
        return { secret: value.secret, otpauthUrl: value.otpauthUrl };
      }
    } catch { /* fail closed */ }
  }
  throw new AuthUnavailableError("The authenticator setup response could not be verified. Please sign in again.");
}

/** Bounded through both network and body parse. No automatic retries of a one-use challenge. */
export async function postTwoStep(path: string, payload: unknown, request: typeof fetch = fetch, timeoutMs?: number): Promise<{ ok: boolean; status: number; body: unknown }> {
  return withAuthDeadline(async signal => {
    const res = await request(path, { method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "same-origin", body: JSON.stringify(payload), signal });
    try {
      return { ok: res.ok, status: res.status, body: await res.json() };
    } catch {
      if (res.ok || signal.aborted) throw new AuthUnavailableError("The two-step sign-in response could not be verified. Please sign in again.");
      return { ok: false, status: res.status, body: null };
    }
  }, timeoutMs);
}

/** Capture only a readable guest state; another session must not be replaced by a challenge reply. */
export function captureTwoStepGuestScope(storage: Pick<typeof import("./auth-storage").AuthStorage, "captureNativeLoginState">): NativeLoginSnapshot | null {
  try {
    const scope = storage.captureNativeLoginState();
    return scope.native === null && scope.team === null ? scope : null;
  } catch { return null; }
}

/** Keep verified responses for an explicit retry only under the same guest state. */
export function persistTwoStepSession(session: TwoStepSession, storage: Pick<typeof import("./auth-storage").AuthStorage, "persistGuestNativeLogin">, scope: NativeLoginSnapshot): NativeLoginSnapshot | null {
  return storage.persistGuestNativeLogin(session.token, session.user, session.expiresIn, scope);
}
