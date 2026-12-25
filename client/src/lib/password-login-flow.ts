import { AuthUnavailableError, withAuthDeadline } from "./auth-transport.ts";
import { safeAuthErrorCode } from "./two-step.ts";
import type { AuthStorage, NativeLoginSnapshot, StoredUser } from "./auth-storage";

type LoginStorage = Pick<typeof AuthStorage, "captureNativeLoginState" | "isNativeLoginStateCurrent" | "persistGuestNativeLogin">;
export function capturePasswordLoginScope(storage: LoginStorage): NativeLoginSnapshot | null {
  try { return storage.captureNativeLoginState(); } catch { return null; }
}
export function isPasswordLoginGuest(storage: LoginStorage, scope: NativeLoginSnapshot | null): scope is NativeLoginSnapshot {
  return scope !== null && scope.native === null && scope.team === null && storage.isNativeLoginStateCurrent(scope);
}
export async function requestPasswordLogin(data: { email: string; password: string }, lifecycle: AbortSignal, request: typeof fetch = fetch, isCurrent: () => boolean = () => true): Promise<{ response: Response; result: unknown; code: string | undefined }> {
  return withAuthDeadline(async signal => {
    if (!isCurrent()) throw new AuthUnavailableError("Your session changed. Reload the page and try again.");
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
export function persistPasswordSession(session: PasswordSession, storage: LoginStorage, scope: NativeLoginSnapshot | null): NativeLoginSnapshot | null {
  if (!isPasswordLoginGuest(storage, scope)) return null;
  return storage.persistGuestNativeLogin(session.token, session.user, session.expiresIn, scope);
}
