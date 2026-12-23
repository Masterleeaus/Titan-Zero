/** Authentication responses contain access/challenge tokens, authenticator seeds and backup codes.
 * Never serialize them into request logs, even if the output would be truncated or redacted. */
export function omitAuthResponseBody(path: string): boolean {
  return /^\/api\/(?:auth|admin\/auth|admin\/team\/auth|team\/auth)(?:\/|$)/i.test(path);
}
