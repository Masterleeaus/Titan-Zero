/**
 * Two-step sign-in hand-off (#471 phase 4).
 * When /api/auth/login answers with twoStepRequired, the challenge is kept for this tab only and the
 * person goes to /two-step to enter a code (or, for a platform admin without two-step, to set it up).
 * The challenge token never goes in the address bar.
 */
import { takeFrontDeskReturn } from "./front-desk-links";

export const TWO_STEP_KEY = "twoStepChallenge";

export interface TwoStepChallenge {
  twoStepRequired: true;
  mode: "verify" | "enrol";
  challengeToken: string;
  expiresIn: number;
}

export function isTwoStepChallenge(body: unknown): body is TwoStepChallenge {
  const b = body as Partial<TwoStepChallenge> | null;
  return !!b && b.twoStepRequired === true && (b.mode === "verify" || b.mode === "enrol") && typeof b.challengeToken === "string";
}

export function startTwoStep(challenge: TwoStepChallenge): void {
  try {
    sessionStorage.setItem(
      TWO_STEP_KEY,
      JSON.stringify({ mode: challenge.mode, challengeToken: challenge.challengeToken, expiresAt: Date.now() + challenge.expiresIn * 1000 }),
    );
  } catch {
    /* storage blocked: the two-step page will ask the person to sign in again */
  }
  window.location.href = "/two-step";
}

export function readTwoStep(): { mode: "verify" | "enrol"; challengeToken: string } | null {
  try {
    const raw = sessionStorage.getItem(TWO_STEP_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { mode?: string; challengeToken?: string; expiresAt?: number };
    if ((value.mode !== "verify" && value.mode !== "enrol") || typeof value.challengeToken !== "string") return null;
    if (typeof value.expiresAt !== "number" || value.expiresAt < Date.now()) return null;
    return { mode: value.mode, challengeToken: value.challengeToken };
  } catch {
    return null;
  }
}

export function clearTwoStep(): void {
  try {
    sessionStorage.removeItem(TWO_STEP_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Where to go after signing in: back to a pending invitation, else the admin or app home. */
export function afterSignInPath(role: string): string {
  try {
    const token = sessionStorage.getItem("pendingInviteToken");
    if (token && /^[0-9a-f]{64}$/.test(token)) return `/invite/${token}`;
  } catch {
    /* fall through */
  }
  if (role === "admin" || role === "super_admin") return "/admin";
  // A Front Desk plugin link opened before sign-in comes back (#707).
  let store: Storage | null = null;
  try { store = sessionStorage; } catch { /* no storage */ }
  return takeFrontDeskReturn(store) ?? "/app";
}
