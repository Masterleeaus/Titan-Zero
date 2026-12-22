// Issue #707: an admin can create the owner-approved Titan Zero paid plans, and nothing else, through the real
// admin plan routes on a disposable PostgreSQL database. Stripe is a local stand-in reached through the real SDK, so
// the test also proves that a refused plan never reaches Stripe.
//
// Runs only with PAYMENT_PG_DISPOSABLE=true and PAYMENT_PG_INTEGRATION_URL pointing at a migrated, throwaway
// database (scripts/payment-postgres-prepare.mjs). Never point it at a real database. It changes the shared Stripe
// settings, so run it one file at a time alongside the other payment tests (--test-concurrency=1, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { register } from 'tsx/esm/api';

// Server modules use extensionless imports, as the bundler resolves them.
register();

const URL_ = process.env.PAYMENT_PG_INTEGRATION_URL;
const skip = process.env.PAYMENT_PG_DISPOSABLE === 'true' && URL_ ? false : 'needs PAYMENT_PG_DISPOSABLE=true and PAYMENT_PG_INTEGRATION_URL';

function standIn() {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const path = req.url.split('?')[0];
      calls.push({ method: req.method, path, form });
      const send = (json) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.method === 'POST' && path === '/v1/products') return send({ id: `prod_${calls.length}`, object: 'product' });
      if (req.method === 'POST' && path === '/v1/prices') return send({ id: `price_${calls.length}`, object: 'price', currency: form.get('currency'), unit_amount: Number(form.get('unit_amount')) });
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: `stand-in has no ${req.method} ${path}` } }));
    });
  });
  return { server, calls };
}

test('admins create only the approved Titan Zero plans, in AUD, and the paid-AI reader accepts them', { skip }, async (t) => {
  process.env.DATABASE_URL = URL_;
  process.env.JWT_SECRET = 'local-test-only-jwt-secret';
  process.env.STRIPE_TEST_STAND_IN = 'true';
  delete process.env.STRIPE_SECRET_KEY;

  const { server, calls } = standIn();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const [{ default: Stripe }, { default: express }, pg] = await Promise.all([import('stripe'), import('express'), import('pg')]);
  const service = await import('../../server/services/stripe-service.ts');
  const { registerPlansRoutes } = await import('../../server/routes/admin/plans-routes.ts');
  const { decodeCommercialGrant } = await import('../../server/workforce/runtime/commercial-entitlement.ts');
  const { pool } = await import('../../server/db.ts');

  const stripe = new Stripe('sk_test_local_stand_in', { apiVersion: '2025-10-29.clover', host: '127.0.0.1', port, protocol: 'http', maxNetworkRetries: 0 });
  const db = new pg.default.Client({ connectionString: URL_ });
  await db.connect();
  const setting = (key, value) => db.query(`INSERT INTO global_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
  for (const [key, value] of [['stripe_secret_key', 'sk_test_local_stand_in'], ['stripe_publishable_key', 'pk_test_local_stand_in'], ['stripe_enabled', true], ['stripe_currency', 'AUD']]) {
    await setting(key, value);
  }
  service.useStripeClientForTests(stripe);

  const admin = express.Router();
  admin.use((req, _res, next) => { req.isAdmin = true; next(); });
  registerPlansRoutes(admin);
  const app = express();
  app.use(express.json());
  app.use('/api/admin', admin);
  const http = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => {
    service.useStripeClientForTests(null);
    http.close();
    server.close();
    await db.end();
    await pool.end();
  });
  const base = `http://127.0.0.1:${http.address().port}/api/admin`;
  const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const run = randomUUID().slice(0, 8);
  const plan = (name, extra = {}) => ({ name: `${name}_${run}`, displayName: name, description: 'Synthetic plan', yearlyPrice: 0, ...extra });
  const stored = async (id) => (await db.query(`SELECT features, is_active, monthly_price, stripe_monthly_price_id FROM plans WHERE id = $1`, [id])).rows[0];
  const stripeCalls = () => calls.filter((c) => c.path === '/v1/products' || c.path === '/v1/prices').length;

  let assistantId;
  await t.test('the Assistant plan at A$99 is created, priced in AUD at Stripe, with the catalogue tier', async () => {
    const res = await send('POST', '/plans', plan('assistant', { monthlyPrice: 99, commercial: { tier: 'assistant', funding: 'managed', origin: 'native' } }));
    assert.equal(res.status, 200, await res.clone().text());
    const json = await res.json();
    assistantId = json.plan.id;
    const row = await stored(assistantId);
    assert.deepEqual(row.features.titan_zero_commercial, { catalogue_version: '2026-12-19', tier: 'assistant', funding: 'managed', origin: 'native', currency: 'AUD' });
    const price = calls.find((c) => c.path === '/v1/prices');
    assert.ok(price, JSON.stringify(calls.map((c) => c.method + ' ' + c.path)) + ' ' + JSON.stringify(json.gatewaySync));
    assert.equal(price.form.get('currency'), 'aud');
    assert.equal(price.form.get('unit_amount'), '9900');
    assert.equal(price.form.get('recurring[interval]'), 'month');
    const grant = decodeCommercialGrant('11111111-1111-4111-8111-111111111111', [{ company_id: '11111111-1111-4111-8111-111111111111', subscription_id: 'sub-1', plan_id: assistantId, features: row.features }]);
    assert.equal(grant?.tier, 'assistant');
    assert.equal(grant?.funding, 'managed');
  });

  await t.test('the Agent Teams plan at A$249 for plugin sites is created', async () => {
    const res = await send('POST', '/plans', plan('agent_team_plugin', { monthlyPrice: 249, commercial: { tier: 'agent_team', funding: 'managed', origin: 'plugin' } }));
    assert.equal(res.status, 200, await res.clone().text());
  });

  await t.test('a wrong price, a yearly price, other gateway prices or the free plan are refused before Stripe', async () => {
    const before = stripeCalls();
    const cases = [
      [plan('wrong', { monthlyPrice: 89, commercial: { tier: 'assistant', funding: 'managed', origin: 'native' } }), /A\$99/],
      [plan('yearly', { monthlyPrice: 249, yearlyPrice: 2490, commercial: { tier: 'agent_team', funding: 'managed', origin: 'native' } }), /yearly/],
      [plan('inr', { monthlyPrice: 99, razorpayMonthlyPrice: 5000, commercial: { tier: 'assistant', funding: 'managed', origin: 'native' } }), /Stripe only/],
      [{ ...plan('x', { monthlyPrice: 99, commercial: { tier: 'assistant', funding: 'managed', origin: 'native' } }), name: 'free' }, /free plan/],
      [plan('badtier', { monthlyPrice: 99, commercial: { tier: 'gold', funding: 'managed', origin: 'native' } }), /tier/],
    ];
    for (const [body, message] of cases) {
      const res = await send('POST', '/plans', body);
      assert.equal(res.status, 400, body.name);
      assert.match((await res.json()).error, message);
    }
    assert.equal(stripeCalls(), before, 'no Stripe call for a refused plan');
  });

  await t.test('raw commercial JSON inside features is refused', async () => {
    const res = await send('POST', '/plans', plan('raw', { monthlyPrice: 99, features: { titan_zero_commercial: { catalogue_version: '2026-12-19', tier: 'agent_team', funding: 'managed', origin: 'native', currency: 'AUD' } } }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /commercial field/);
  });

  await t.test('an own-key plan is refused while active, and kept ready when inactive', async () => {
    const active = await send('POST', '/plans', plan('byok_active', { monthlyPrice: 79, isActive: true, commercial: { tier: 'assistant', funding: 'byok', origin: 'native' } }));
    assert.equal(active.status, 400);
    assert.match((await active.json()).error, /own AI key/);
    const inactive = await send('POST', '/plans', plan('byok_ready', { monthlyPrice: 79, isActive: false, commercial: { tier: 'assistant', funding: 'byok', origin: 'native' } }));
    assert.equal(inactive.status, 200, await inactive.clone().text());
  });

  await t.test('Stripe set to another currency refuses a Titan Zero plan, and still allows an ordinary one', async () => {
    await setting('stripe_currency', 'USD');
    const before = stripeCalls();
    const res = await send('POST', '/plans', plan('usd', { monthlyPrice: 99, commercial: { tier: 'assistant', funding: 'managed', origin: 'native' } }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /AUD/);
    assert.equal(stripeCalls(), before);
    const sync = await send('POST', `/plans/${assistantId}/sync/stripe`, {});
    assert.equal(sync.status, 400, 'a Titan Zero plan is not synced to Stripe in another currency');
    assert.equal(stripeCalls(), before);
    const ordinary = await send('POST', '/plans', plan('legacy_pro', { monthlyPrice: 29 }));
    assert.equal(ordinary.status, 200, await ordinary.clone().text());
    await setting('stripe_currency', 'AUD');
  });

  await t.test('editing a Titan Zero plan keeps its tier, and a price change away from the approved one is refused', async () => {
    const refused = await send('PATCH', `/plans/${assistantId}`, { monthlyPrice: 120 });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /A\$99/);
    const edit = await send('PATCH', `/plans/${assistantId}`, { description: 'Edited', features: { badge: 'popular' } });
    assert.equal(edit.status, 200, await edit.clone().text());
    const row = await stored(assistantId);
    assert.equal(row.features.badge, 'popular');
    assert.equal(row.features.titan_zero_commercial.tier, 'assistant', 'the tier survives an edit of other features');
  });

  await t.test('the tier can be changed with matching price, or removed', async () => {
    const change = await send('PATCH', `/plans/${assistantId}`, { monthlyPrice: 249, commercial: { tier: 'agent_team', funding: 'managed', origin: 'native' } });
    assert.equal(change.status, 200, await change.clone().text());
    assert.equal((await stored(assistantId)).features.titan_zero_commercial.tier, 'agent_team');
    const clear = await send('PATCH', `/plans/${assistantId}`, { commercial: null });
    assert.equal(clear.status, 200);
    const row = await stored(assistantId);
    assert.equal(row.features.titan_zero_commercial, undefined);
    assert.equal(row.features.badge, 'popular');
  });
});
