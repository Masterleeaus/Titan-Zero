/** Auth requests must finish even when the network accepts a connection but never
 * returns a response (or response body). Keep auth failures distinct from outages.
 * No tokens or response bodies are logged by this module.
 */
import { nativeSessionIdentity, sameNativeRefreshScope, sameNativeRequestScope } from "./workspace-company-request.ts";

export const AUTH_REQUEST_TIMEOUT_MS = 15_000;

export class AuthUnavailableError extends Error {
  constructor(message = "The sign-in service is unavailable. Please try again.") {
    super(message);
    this.name = "AuthUnavailableError";
  }
}

export class AuthSessionEndedError extends Error {
  constructor() {
    super("Your session has ended. Please sign in again.");
    this.name = "AuthSessionEndedError";
  }
}

/** Race the entire operation, including body parsing, and abort the underlying
 * fetch. The race also bounds a fetch adapter that ignores AbortSignal. */
export async function withAuthDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = AUTH_REQUEST_TIMEOUT_MS,
  externalSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        const cancel = () => {
          reject(new DOMException("Request cancelled", "AbortError"));
          controller.abort();
        };
        if (externalSignal?.aborted) {
          cancel();
          return;
        }
        externalSignal?.addEventListener("abort", cancel, { once: true });
        removeAbort = () => externalSignal?.removeEventListener("abort", cancel);
        timer = setTimeout(() => {
          reject(new AuthUnavailableError("The sign-in request timed out. Please try again."));
          controller.abort();
        }, timeoutMs);
      }),
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
        return operation(controller.signal);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    removeAbort?.();
  }
}

export function isAuthSessionEnded(error: unknown): boolean {
  if (error instanceof AuthSessionEndedError) return true;
  if (!error || typeof error !== "object") return false;
  const value = error as { status?: unknown; data?: { code?: unknown } };
  return value.status === 401 || (value.status === 403 && value.data?.code === "ACCOUNT_SUSPENDED");
}

interface RefreshStorage {
  getToken(): string | null;
  getTeamToken(): string | null;
  isTokenExpired(): boolean;
  setToken(token: string): boolean;
  setTokenExpiry(seconds: number): boolean;
  updateLastActivity(): void;
  clearAuth(): boolean;
}
interface RefreshResult { token?: unknown; expiresIn?: unknown; error?: unknown; code?: unknown }

/** One refresh request per browser runtime, shared by all simultaneous callers.
 * A failed temporary refresh preserves the stored session; callers receive a
 * typed recovery error. A late reply can never overwrite a changed login.
 */
export function createRefreshController(
  storage: RefreshStorage,
  request: typeof fetch = (input, init) => fetch(input, init),
  timeoutMs = AUTH_REQUEST_TIMEOUT_MS,
) {
  let flight: Promise<boolean> | null = null;
  let flightToken: string | null = null;
  let failedToken: string | null = null;
  let failedUntil = 0;
  let lastFailure: AuthUnavailableError | null = null;

  function resetFailure() {
    failedToken = null;
    failedUntil = 0;
    lastFailure = null;
  }

  function refresh(): Promise<boolean> {
    const originalToken = storage.getToken();
    if (flight) {
      if (!storage.getTeamToken() && originalToken === flightToken) return flight;
      return Promise.reject(new AuthUnavailableError("Your session changed. Sign in again before continuing."));
    }
    if (!originalToken) return Promise.resolve(false);
    const originalHeader = "Bearer " + originalToken;
    const scopeChanged = () => new AuthUnavailableError("Your session changed. Sign in again before continuing.");
    if (storage.getTeamToken() || !nativeSessionIdentity(originalHeader)) return Promise.reject(scopeChanged());
    if (lastFailure && failedToken === originalToken && Date.now() < failedUntil) {
      return Promise.reject(lastFailure);
    }
    const work = async () => {
      try {
        const { response, data } = await withAuthDeadline(async signal => {
          const response = await request("/api/auth/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            signal,
          });
          // A 401 is definitive even if its error body is absent. For 400/403
          // only the explicit server auth error is terminal, not a proxy error.
          let data: RefreshResult = {};
          if (response.status !== 401) {
            try {
              const value: unknown = await response.json();
              if (value && typeof value === "object") data = value as RefreshResult;
            } catch {
              if (signal.aborted) throw new AuthUnavailableError();
            }
          }
          return { response, data };
        }, timeoutMs);
        if (storage.getTeamToken()) throw scopeChanged();
        const current = storage.getToken();
        if (current !== originalToken) {
          // Another login/logout/company selection won the race. Do not mutate it.
          if (!current) return false;
          if (!storage.isTokenExpired() && sameNativeRequestScope(originalHeader, "Bearer " + current)) return true;
          throw scopeChanged();
        }
        if (!response.ok) {
          if (response.status === 401 ||
              (response.status === 400 && data.error === "Refresh token is required") ||
              (response.status === 403 && data.code === "ACCOUNT_SUSPENDED")) {
            storage.clearAuth();
            resetFailure();
            return false;
          }
          throw new AuthUnavailableError();
        }
        if (typeof data.token !== "string" || !data.token ||
            typeof data.expiresIn !== "number" || !Number.isFinite(data.expiresIn) || data.expiresIn <= 0) {
          throw new AuthUnavailableError("The sign-in response could not be verified. Please try again.");
        }
        if (!sameNativeRefreshScope(originalHeader, "Bearer " + data.token)) throw scopeChanged();
        if (!storage.setToken(data.token) || !storage.setTokenExpiry(data.expiresIn)) {
          throw new AuthUnavailableError("Your browser could not save the session. Please try again.");
        }
        storage.updateLastActivity();
        resetFailure();
        return true;
      } catch (error) {
        // Network, proxy, timeout, malformed response and rate-limit errors do
        // not revoke an otherwise valid session. Briefly coalesce automatic
        // retry storms; the explicit Retry button clears this cooldown.
        const failure = error instanceof AuthUnavailableError ? error : new AuthUnavailableError();
        failedToken = storage.getToken() === originalToken ? originalToken : null;
        failedUntil = Date.now() + 2_000;
        lastFailure = failure;
        throw failure;
      }
    };
    flightToken = originalToken;
    flight = work().finally(() => { flight = null; flightToken = null; });
    return flight;
  }
  return { refresh, resetFailure };
}
