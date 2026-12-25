import { AuthUnavailableError, withAuthDeadline } from "./auth-transport.ts";
import { safeAuthErrorCode } from "./two-step.ts";
import type { AuthStorage, StoredUser } from "./auth-storage";

type LoginStorage = Pick<typeof AuthStorage, "getToken" | "getTeamToken" | "setAuthData" | "clearAuth" | "removeToken" | "removeUser">;
type LoginScope = { native: string | null; team: string | null };
export function capturePasswordLoginScope(storage: LoginStorage): LoginScope {
  return { native: storage.getToken(), team: storage.getTeamToken() };
}
export function isPasswordLoginGuest(storage: LoginStorage, scope: LoginScope): boolean {
  return scope.native === null && scope.team === null && storage.getToken() === scope.native && storage.getTeamToken() === scope.team;
}
export async function requestPasswordLogin(data: { email: string; password: string }, lifecycle: AbortSignal, request: typeof fetch = fetch): Promise<{ response: Response; result: unknown; code: string | undefined }> {
  return withAuthDeadline(async signal => {
    const response = await request("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(data), signal,
    });
    if (!response.ok) {
      let code: string | undefined;
      if (response.status === 403) { try { code = safeAuthErrorCode(await response.json()); } catch { /* generic refusal */ } }
      return { response, result: null, code };
    }
    return { response, result: await response.json(), code: undefined };
  }, undefined, lifecycle);
}
type PasswordSession = { token: string; user: StoredUser & { role: string }; expiresIn: number };
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
export function verifiedPasswordSession(body: unknown, email: string): PasswordSession {
  const session = body as { token?: unknown; user?: Record<string, unknown>; expiresIn?: unknown; twoStepRequired?: unknown } | null;
  const user = session?.user;
  // Native database users have string identifiers; the legacy storage interface uses numeric IDs.
  if (!session || session.twoStepRequired === true || !nonempty(session.token) || !user || !nonempty(user.id) || typeof user.name !== "string" || !nonempty(user.role) || !nonempty(user.email) || user.email.trim().toLowerCase() !== email.trim().toLowerCase() || typeof session.expiresIn !== "number" || !Number.isFinite(session.expiresIn) || session.expiresIn <= 0) {
    throw new AuthUnavailableError("The sign-in response could not be verified. Please try again.");
  }
  return { token: session.token, user: user as unknown as PasswordSession["user"], expiresIn: session.expiresIn };
}
export function persistPasswordSession(session: PasswordSession, storage: LoginStorage, scope: LoginScope): boolean {
  if (!isPasswordLoginGuest(storage, scope)) return false;
  let saved = false;
  try { saved = storage.setAuthData(session.token, session.user, undefined, session.expiresIn); } catch { /* partial persistence is handled below */ }
  const current = storage.getToken();
  if (saved && current === session.token && storage.getTeamToken() === scope.team) return true;
  if (current === session.token || current === scope.native) {
    try {
      // Only remove this attempt's native persistence; do not clear an independently created team session.
      if (storage.getTeamToken()) {
        if (storage.getToken() === current) { storage.removeToken(); storage.removeUser(); }
      } else if (storage.getToken() === current) storage.clearAuth();
    } catch { /* no navigation on incomplete persistence */ }
  }
  return false;
}
