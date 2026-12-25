import { AUTH_REQUEST_TIMEOUT_MS, AuthUnavailableError, withAuthDeadline } from "./auth-transport";

export async function requestRegistrationOtp(data: { email: string; name: string }, lifecycle: AbortSignal, failureMessage: string, request: typeof fetch = fetch, timeoutMs = AUTH_REQUEST_TIMEOUT_MS): Promise<void> {
  return withAuthDeadline(async signal => {
    const response = await request("/api/auth/send-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email: data.email, name: data.name }),
      signal,
    });
    let result: unknown;
    try { result = await response.json(); } catch { throw new AuthUnavailableError("We could not confirm whether the verification code was sent. Please try again."); }
    if (!response.ok) {
      const error = (result as { error?: unknown } | null)?.error;
      throw new Error(typeof error === "string" && error.trim() ? error : failureMessage);
    }
    if ((result as { success?: unknown } | null)?.success !== true) throw new AuthUnavailableError("We could not confirm whether the verification code was sent. Please try again.");
  }, timeoutMs, lifecycle);
}
