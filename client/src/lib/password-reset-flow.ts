import { withAuthDeadline } from './auth-transport.ts';

type ResetReply = { ok: boolean; status: number; body: { success?: unknown; resetToken?: unknown; error?: unknown } | null };

/** Bound both transport and body parsing. A proof remains local to the one request chain. */
export function passwordResetRequest(path: string, payload: Record<string, string>, request: typeof fetch = fetch, deadline = withAuthDeadline): Promise<ResetReply> {
  return deadline(async signal => {
    const response = await request(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      body: JSON.stringify(payload),
    });
    const body: unknown = await response.json();
    return { ok: response.ok, status: response.status, body: body as ResetReply['body'] };
  });
}

export function requiresFreshResetProof(reply: ResetReply): boolean {
  return reply.status === 404 || reply.status >= 500 ||
    reply.body?.error === 'Verification code has expired. Please request a new code.' ||
    reply.body?.error === 'Too many incorrect attempts. Please request a new code.' ||
    reply.body?.error === 'Verification code is no longer available. Please request a new code.';
}

/** Only known, definitive pre-write refusals permit a new proof; everything else is uncertain. */
export function definitiveResetRefusal(reply: ResetReply): boolean {
  return !reply.ok && ((reply.status === 400 && typeof reply.body?.error === 'string' && [
    'Email, reset token and new password are required',
    'Password must be at least 6 characters',
    'Password reset session expired. Please start over.',
  ].includes(reply.body.error)) || (reply.status === 404 && reply.body?.error === 'User not found'));
}

export const RESET_CODE_COPY = {
  confirmed: 'If an account exists and reset email is available, check your inbox for a verification code. If no code arrives, contact your administrator.',
  unconfirmed: 'We could not confirm the reset request. If a verification code arrives, enter it below; otherwise wait before requesting another.',
  rejected: 'The request was not accepted. Check the email address or wait before trying again.',
};
export const RESET_UNCERTAIN_COPY = 'We could not confirm whether your password changed. Try signing in with your new password first; if that does not work, request a new verification code.';
