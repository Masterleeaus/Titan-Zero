// Stripe credit purchases and chargebacks commit all-or-nothing (#1409, PR 1421), on disposable PostgreSQL.
// The schema is the real one: base 0000 plus every migration from scripts/run-safe-migration.mjs. No Stripe call
// is made and no payment credential is used; the ledger functions take the event's fields directly.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import pg from 'pg';
import { createScratchDatabase, enabled } from './support/tenancy-migration-chain.mjs';
import { observePoolClientClosure } from './support/pool-client-close.mjs';

const root = new URL('../../', import.meta.url);
const CREDIT_STEPS = ['payment_transaction', 'credit_transaction', 'balance'];
const CHARGEBACK_STEPS = ['credits_reversed', 'refund', 'transaction_refunded', 'user_suspended'];

let scratch;
let pool;
let closePool;
let ledger;

before(async () => {
  if (!enabled) return;
  scratch = await createScratchDatabase();
  const setup = new pg.Client({ connectionString: scratch.url });
  await setup.connect();
  try {
    await setup.query(readFileSync(new URL('migrations/0000_damp_spectrum.sql', root), 'utf8'));
  } finally {
    await setup.end();
  }
  await promisify(execFile)(process.execPath, ['scripts/run-safe-migration.mjs'], {
    cwd: new URL('.', root),
    env: { ...process.env, DATABASE_URL: scratch.url },
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
  });
  pool = new pg.Pool({ connectionString: scratch.url, max: 8 });
  closePool = observePoolClientClosure(pool);
  // The later migrations ran (tenant RLS on the payment tables, plugin checkout intents), not only the base file.
  const migrated = await pool.query(`SELECT to_regclass('public.tzfd_plugin_checkout_intents') AS intents,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.payment_transactions'::regclass) AS payment_rls`);
  assert.ok(migrated.rows[0].intents, 'run-safe-migration did not apply the later migrations');
  assert.equal(migrated.rows[0].payment_rls, true);
  ledger = await import('../../server/engines/payment/gateways/stripe/ledger.ts');
});

after(async () => {
  await closePool?.();
  await scratch?.drop();
});

let sequence = 0;
async function seedUser(credits = 0) {
  sequence += 1;
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, credits) VALUES ($1, 'not-a-real-hash', 'Ledger test', $2) RETURNING id`,
    [`ledger-${process.pid}-${sequence}@example.test`, credits],
  );
  const pkg = await pool.query(
    `INSERT INTO credit_packages (name, credits, price) VALUES ($1, 500, '19.00') RETURNING id`,
    [`Ledger pack ${sequence}`],
  );
  return { userId: rows[0].id, packageId: pkg.rows[0].id, gatewayId: `pi_test_${process.pid}_${sequence}` };
}

function purchase(seed, credits = 500) {
  return {
    userId: seed.userId,
    gatewayId: seed.gatewayId,
    packageId: seed.packageId,
    credits,
    amount: '19.00',
    currency: 'AUD',
    paymentDescription: 'Ledger pack Credit Purchase',
    creditDescription: 'Purchased Ledger pack',
  };
}

async function purchaseState(seed) {
  const [user, payments, creditRows] = await Promise.all([
    pool.query('SELECT credits, is_active FROM users WHERE id = $1', [seed.userId]),
    pool.query(`SELECT id, status FROM payment_transactions WHERE gateway = 'stripe' AND gateway_transaction_id = $1`, [seed.gatewayId]),
    pool.query('SELECT amount FROM credit_transactions WHERE stripe_payment_id = $1', [seed.gatewayId]),
  ]);
  return {
    credits: user.rows[0].credits,
    active: user.rows[0].is_active,
    payments: payments.rows,
    creditRows: creditRows.rows.length,
  };
}

async function chargebacks(transactionId) {
  const { rows } = await pool.query('SELECT gateway_refund_id, credits_reversed, user_suspended FROM refunds WHERE transaction_id = $1', [transactionId]);
  return rows;
}

const failAt = (target) => (step) => {
  if (step === target) throw new Error(`injected failure after ${step}`);
};

const opts = { skip: !enabled, timeout: 300000 };

test('a credit purchase records the payment, the ledger row and the balance once', opts, async () => {
  const seed = await seedUser(20);
  const first = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
  assert.equal(first.created, true);
  assert.equal(first.creditsAdded, true);
  const replay = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
  assert.deepEqual(replay, { created: false, transactionId: first.transactionId });
  const state = await purchaseState(seed);
  assert.equal(state.credits, 520);
  assert.equal(state.payments.length, 1);
  assert.equal(state.payments[0].status, 'completed');
  assert.equal(state.creditRows, 1);
});

for (const step of CREDIT_STEPS) {
  test(`a credit purchase that fails after ${step} leaves nothing, and the retry adds the credits once`, opts, async () => {
    const seed = await seedUser(5);
    await assert.rejects(ledger.recordStripeCreditPurchase(pool, purchase(seed), failAt(step)), /injected failure/);
    assert.deepEqual(await purchaseState(seed), { credits: 5, active: true, payments: [], creditRows: 0 });

    const retry = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
    assert.equal(retry.created, true);
    assert.equal(retry.creditsAdded, true);
    const again = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
    assert.equal(again.created, false);
    const state = await purchaseState(seed);
    assert.equal(state.credits, 505);
    assert.equal(state.payments.length, 1);
    assert.equal(state.creditRows, 1);
  });
}

test('copies of one credit purchase delivered at the same time add the credits once', opts, async () => {
  const seed = await seedUser(0);
  const results = await Promise.all(Array.from({ length: 6 }, () => ledger.recordStripeCreditPurchase(pool, purchase(seed))));
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(new Set(results.map((result) => result.transactionId)).size, 1);
  const state = await purchaseState(seed);
  assert.equal(state.credits, 500);
  assert.equal(state.payments.length, 1);
  assert.equal(state.creditRows, 1);
});

test('credits an older code path already gave are not given again when the payment row is added', opts, async () => {
  const seed = await seedUser(0);
  // The old payment-result page gave the credits first and could stop before writing the payment row.
  await pool.query(`INSERT INTO credit_transactions (user_id, type, amount, description, stripe_payment_id) VALUES ($1, 'credit', 500, 'Purchased Ledger pack', $2)`, [seed.userId, seed.gatewayId]);
  await pool.query('UPDATE users SET credits = 500 WHERE id = $1', [seed.userId]);
  const repaired = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
  assert.equal(repaired.created, true);
  assert.equal(repaired.creditsAdded, false);
  const state = await purchaseState(seed);
  assert.equal(state.credits, 500);
  assert.equal(state.payments.length, 1);
  assert.equal(state.creditRows, 1);
});

test('a purchase for a user that does not exist records nothing', opts, async () => {
  const seed = await seedUser(0);
  const missing = { ...purchase(seed), userId: '00000000-0000-0000-0000-000000000000', gatewayId: `${seed.gatewayId}_missing` };
  await assert.rejects(ledger.recordStripeCreditPurchase(pool, missing));
  const { rows } = await pool.query(`SELECT 1 FROM payment_transactions WHERE gateway_transaction_id = $1`, [missing.gatewayId]);
  assert.equal(rows.length, 0);
});

async function purchased(credits = 0) {
  const seed = await seedUser(credits);
  const bought = await ledger.recordStripeCreditPurchase(pool, purchase(seed));
  return { ...seed, transactionId: bought.transactionId, disputeId: `dp_test_${process.pid}_${sequence}` };
}

function dispute(seed) {
  return { chargeId: seed.gatewayId, disputeId: seed.disputeId, reason: 'fraudulent', status: 'needs_response', disputeAmount: 1900 };
}

test('a chargeback takes the credits back, records the dispute and suspends the user once', opts, async () => {
  const seed = await purchased(30);
  const first = await ledger.recordStripeChargeback(pool, dispute(seed));
  assert.equal(first.outcome, 'recorded');
  assert.equal(first.creditsReversed, 500);
  const replay = await ledger.recordStripeChargeback(pool, dispute(seed));
  assert.deepEqual(replay, { outcome: 'already_recorded', userId: seed.userId, transactionId: seed.transactionId });
  const state = await purchaseState(seed);
  assert.equal(state.credits, 30);
  assert.equal(state.active, false);
  assert.equal(state.payments[0].status, 'refunded');
  assert.deepEqual(await chargebacks(seed.transactionId), [{ gateway_refund_id: seed.disputeId, credits_reversed: 500, user_suspended: true }]);
});

for (const step of CHARGEBACK_STEPS) {
  test(`a chargeback that fails after ${step} leaves nothing, and the retry takes the credits once`, opts, async () => {
    const seed = await purchased(30);
    await assert.rejects(ledger.recordStripeChargeback(pool, dispute(seed), failAt(step)), /injected failure/);
    const untouched = await purchaseState(seed);
    assert.equal(untouched.credits, 530);
    assert.equal(untouched.active, true);
    assert.equal(untouched.payments[0].status, 'completed');
    assert.deepEqual(await chargebacks(seed.transactionId), []);

    assert.equal((await ledger.recordStripeChargeback(pool, dispute(seed))).outcome, 'recorded');
    assert.equal((await ledger.recordStripeChargeback(pool, dispute(seed))).outcome, 'already_recorded');
    const state = await purchaseState(seed);
    assert.equal(state.credits, 30);
    assert.equal(state.active, false);
    assert.equal(state.payments[0].status, 'refunded');
    assert.equal((await chargebacks(seed.transactionId)).length, 1);
  });
}

test('copies of one chargeback delivered at the same time take the credits once', opts, async () => {
  const seed = await purchased(30);
  const results = await Promise.all(Array.from({ length: 6 }, () => ledger.recordStripeChargeback(pool, dispute(seed))));
  assert.equal(results.filter((result) => result.outcome === 'recorded').length, 1);
  assert.equal(results.filter((result) => result.outcome === 'already_recorded').length, 5);
  const state = await purchaseState(seed);
  assert.equal(state.credits, 30);
  assert.equal((await chargebacks(seed.transactionId)).length, 1);
});

test('a chargeback never takes the balance below zero', opts, async () => {
  const seed = await purchased(0);
  await pool.query('UPDATE users SET credits = 120 WHERE id = $1', [seed.userId]);
  assert.equal((await ledger.recordStripeChargeback(pool, dispute(seed))).outcome, 'recorded');
  assert.equal((await purchaseState(seed)).credits, 0);
});

test('a chargeback for an unknown charge changes nothing', opts, async () => {
  const seed = await purchased(0);
  const outcome = await ledger.recordStripeChargeback(pool, { ...dispute(seed), chargeId: 'ch_unknown' });
  assert.deepEqual(outcome, { outcome: 'no_transaction' });
  assert.equal((await purchaseState(seed)).credits, 500);
});
