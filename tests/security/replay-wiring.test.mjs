// Wiring regression test: Plivo webhooks call the replay guard after signature verification; the mounted Stripe
// webhook verifies first and its money-moving handlers are idempotent per event.
// Static source test: no server, database or network is started.
// Run: node --test --experimental-transform-types tests/security/replay-wiring.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

const STRIPE_ROUTES = 'server/engines/payment/gateways/stripe/routes.ts';
const STRIPE_HANDLERS = 'server/engines/payment/gateways/stripe/handlers.ts';
const PLIVO_ROUTES = 'server/engines/plivo/routes/plivo-webhooks.ts';

// The mounted Stripe webhook (#1409) has no in-memory replay guard: Stripe redelivers an event after a slow or
// failed reply, so the same event id can arrive again legitimately. Every handler that moves money or credits
// instead takes a per-event lock and returns early when the event is already recorded.
function handlerBody(src, name) {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const next = src.indexOf('\nexport async function ', start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

test('mounted Stripe webhook dispatches only after signature verification', () => {
  const src = read(STRIPE_ROUTES);
  const start = src.indexOf("router.post('/webhook'");
  assert.ok(start >= 0, "router.post('/webhook') must exist");
  const handler = src.slice(start);
  const verify = handler.indexOf('verifyStripeWebhookEvent(');
  const dispatch = handler.indexOf('switch (event.type)');
  assert.ok(verify > 0 && dispatch > verify, 'events are handled only after verification');
});

test('checkout completion is idempotent per payment for subscriptions and credits', () => {
  const body = handlerBody(read(STRIPE_HANDLERS), 'handleCheckoutSessionCompleted');
  assert.match(body, /subscription_already_processed/);
  assert.match(body, /credits_already_processed/);
  const subscription = body.indexOf('subscription_already_processed');
  const credits = body.indexOf('credits_already_processed');
  for (const at of [subscription, credits]) {
    const lock = body.lastIndexOf('withPaymentEvent(gatewayId', at);
    assert.ok(lock >= 0 && at - lock < 400, 'the check runs inside a per-event lock');
    assert.match(body.slice(lock, at), /getPaymentTransactionByGatewayId\('stripe', gatewayId\)/);
  }
  // Credits are only awarded behind that check.
  assert.ok(body.indexOf('handleCreditsCheckout(') > credits, 'credits are awarded only after the duplicate check');
});

test('a renewal is recorded once per payment', () => {
  const body = handlerBody(read(STRIPE_HANDLERS), 'handleInvoicePaymentSucceeded');
  assert.match(body, /withPaymentEvent\(gatewayId/);
  assert.match(body, /renewal_already_processed/);
});

test('a dispute reverses credits and suspends once per dispute', () => {
  const src = read(STRIPE_HANDLERS);
  assert.match(handlerBody(src, 'handleChargeDispute'), /withPaymentEvent\(`dispute:\$\{dispute\.id\}`/);
  const apply = src.slice(src.indexOf('async function applyChargeDispute('));
  const check = apply.indexOf('dispute_already_processed');
  assert.ok(check > 0, 'the dispute is checked against recorded refunds');
  assert.match(apply.slice(0, check), /refund\.gatewayRefundId === dispute\.id/);
  for (const effect of ['updateUserCredits(', 'createRefund(', 'sendAccountSuspended(']) {
    assert.ok(apply.indexOf(effect) > check, `${effect} runs only after the duplicate check`);
  }
});

test('a refund is recorded once per charge', () => {
  assert.match(handlerBody(read(STRIPE_HANDLERS), 'handleChargeRefunded'), /refund_already_exists/);
});

test('plivo-webhooks.ts imports createReplayGuard and builds a guard', () => {
  const src = read(PLIVO_ROUTES);
  assert.match(src, /import\s*\{\s*createReplayGuard\s*\}\s*from\s*'\.\.\/\.\.\/\.\.\/middleware\/webhook-replay'/);
  assert.match(src, /const\s+plivoReplayGuard\s*=\s*createReplayGuard\(/);
});

test('plivo replay middleware runs after signature verification in every verifyPlivo chain', () => {
  const src = read(PLIVO_ROUTES);
  const chain = src.match(/const\s+verifyPlivo\s*=\s*\[([^\]]*)\]/);
  assert.ok(chain, 'verifyPlivo must be an ordered chain');
  const parts = chain[1].split(',').map((s) => s.trim());
  assert.deepEqual(parts, ['verifyPlivoSignature', 'verifyPlivoReplay']);
  assert.match(src, /plivoReplayGuard\.check\(/);
  assert.match(src, /status\(409\)/);
});

test('plivo replay refusal on capacity returns 503 with a generic body, inside the middleware and before next()', () => {
  const src = read(PLIVO_ROUTES);
  const start = src.indexOf('const verifyPlivoReplay');
  const end = src.indexOf('const verifyPlivo = [', start);
  assert.ok(start > 0 && end > start, 'verifyPlivoReplay middleware not found');
  const mw = src.slice(start, end);
  const cap = mw.indexOf("replay.reason === 'capacity'");
  assert.ok(cap > 0, 'capacity branch missing');
  const block = mw.slice(mw.indexOf('{', cap), mw.indexOf('return;', cap));
  assert.match(block, /res\.status\(503\)\.json\(\{ error: 'Webhook temporarily unavailable' \}\)/);
  // The 503 body carries no reason or internal detail.
  assert.doesNotMatch(block, /reason/);
  // Capacity is checked before the 409 branch and before next() advances the chain.
  assert.ok(mw.indexOf('status(409)') > cap, 'capacity branch must precede the 409 branch');
  assert.ok(mw.indexOf('next()') > mw.indexOf('status(409)'), 'next() must come after refusal handling');
});

// Every catch block in the Plivo routes that answers the request must answer 5xx, never 2xx.
// A 2xx tells Plivo the event was handled, so it does not retry and the event is lost.
function responderCatchBodies(src) {
  const bodies = [];
  const re = /\} catch \(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const open = src.indexOf('{', m.index + 2);
    let depth = 0;
    let i = open;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    const body = src.slice(open + 1, i);
    if (/\bres\b/.test(body)) bodies.push(body);
  }
  return bodies;
}

test('plivo catch blocks that answer the request return 500, never 2xx', () => {
  const src = read(PLIVO_ROUTES);
  const bodies = responderCatchBodies(src);
  // Ten responder catches: incoming, answer x2, status x2, recording x3, transfer, hangup, transfer-XML.
  assert.ok(bodies.length >= 10, `expected at least 10 responder catch blocks, found ${bodies.length}`);
  for (const body of bodies) {
    assert.doesNotMatch(body, /sendStatus\(\s*2\d\d\s*\)/, 'catch sends a 2xx status');
    assert.doesNotMatch(body, /status\(\s*2\d\d\s*\)/, 'catch sets a 2xx status');
    assert.match(body, /sendWebhookInternalError\(res\)/, 'catch does not use the 500 helper');
  }
  const helper = src.slice(src.indexOf('const sendWebhookInternalError'), src.indexOf('const sendWebhookInternalError') + 300);
  assert.match(helper, /res\.status\(500\)\.json\(\{ error: 'Internal error' \}\)/);
  assert.doesNotMatch(helper, /error\.message|stack/);
});
