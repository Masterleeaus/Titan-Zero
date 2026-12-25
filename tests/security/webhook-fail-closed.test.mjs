// Security regression test: webhooks must fail closed when their secret is missing.
// Static text test: the middleware and route are read as source, so no server is started.
// Run: node --test --experimental-transform-types tests/security/webhook-fail-closed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

const MIDDLEWARE = 'server/middleware/webhookValidation.ts';
const STRIPE_ROUTES = 'server/engines/payment/gateways/stripe/routes.ts';
const STRIPE_VERIFY = 'server/engines/payment/gateways/stripe/webhook-verify.ts';

// Matches an `if (!<something>Secret...) { ... }` guard whose body has no nested braces.
const SECRET_GUARD = /if\s*\(\s*!\s*\w*[sS]ecret\w*\b[^)]*\)\s*\{([^}]*)\}/g;

test('webhookValidation.ts has secret-missing guards that reject instead of calling next()', () => {
  const src = read(MIDDLEWARE);
  const bodies = [...src.matchAll(SECRET_GUARD)].map((m) => m[1]);
  // Guards for Stripe, Razorpay and the generic HMAC validator. Require them, so the check cannot pass vacuously.
  assert.ok(bodies.length >= 3, `expected at least 3 secret-missing guards, found ${bodies.length}`);
  for (const body of bodies) {
    assert.doesNotMatch(body, /\bnext\s*\(/, `secret-missing branch must not call next(): ${body.trim()}`);
    assert.match(body, /throw\s+new\s+WebhookValidationError/, 'secret-missing branch must throw WebhookValidationError');
  }
});

test('webhookValidation.ts has no return-next shortcut anywhere', () => {
  assert.doesNotMatch(read(MIDDLEWARE), /return\s+next\s*\(\s*\)/);
});

test('Stripe validator rejects when STRIPE_WEBHOOK_SECRET is unset', () => {
  const src = read(MIDDLEWARE);
  assert.match(src, /if\s*\(\s*!webhookSecret\s*\)\s*\{\s*throw new WebhookValidationError\("stripe"/);
});

test('mounted Stripe /webhook refuses with 503 when the webhook secret is unset, before any event is read', () => {
  const verify = read(STRIPE_VERIFY);
  const guard = verify.indexOf('throw new StripeWebhookSecretMissingError()');
  const construct = verify.indexOf('stripe.webhooks.constructEvent(');
  assert.ok(guard > 0 && construct > guard, 'a missing secret throws before constructEvent');
  const src = read(STRIPE_ROUTES);
  const start = src.indexOf("router.post('/webhook'");
  assert.ok(start >= 0, "router.post('/webhook') must exist");
  const handler = src.slice(start);
  assert.match(handler, /if\s*\(\s*err instanceof StripeWebhookSecretMissingError\s*\)\s*\{[\s\S]*?return res\.status\(503\)/,
    'a missing secret returns 503');
  assert.ok(handler.indexOf('return res.status(503)') < handler.indexOf('switch (event.type)'), 'the refusal comes before any event is handled');
});
