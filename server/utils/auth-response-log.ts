/** Authentication and exact Stripe credential-bearing/recovery responses must
 * never be serialized into request logs, even if output is truncated later.
 * Checkout URLs and payment-intent client secrets are not ordinary telemetry. */
export function omitAuthResponseBody(path: string): boolean {
  return /^\/api\/(?:auth|admin\/auth|admin\/team\/auth|team\/auth)(?:\/|$)/i.test(path) ||
    /^\/api\/stripe\/(?:create-checkout-session|create-payment-intent|plugin-checkout|subscription-checkout-status|subscription-checkout-release)\/?$/i.test(path);
}
