// Issue #707: the Stripe subscription path end to end on a disposable PostgreSQL database.
//
// The real routes and webhook handlers run against a real database built from the migrations. Stripe is a local
// stand-in reached through the real Stripe SDK, answering in the shapes of the API version the app pins
// (2025-10-29.clover: billing periods on subscription items, invoice subscription under parent). Webhooks are
// signed with the SDK's own test signer and checked by the real verifier. No request leaves this machine.
//
// Proves: an owner buys the Assistant or Agent Team plan for their business, the subscription is bound to that
// business, a renewal extends it, a failed payment and a cancellation end paid AI, an older Stripe subscription
// can't change the current one, a non-owner can't buy, and the admin manual switch binds the business too.
//
// Runs only with PAYMENT_PG_DISPOSABLE=true and PAYMENT_PG_INTEGRATION_URL pointing at an empty, migrated,
// throwaway database (base schema 0000 then `npm run db:migrate`). Never point it at a real database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { register } from 'tsx/esm/api';

// Server modules use extensionless imports, as the bundler resolves them.
register();

const URL_ = process.env.PAYMENT_PG_INTEGRATION_URL;
const skip = process.env.PAYMENT_PG_DISPOSABLE === 'true' && URL_ ? false : 'needs PAYMENT_PG_DISPOSABLE=true and PAYMENT_PG_INTEGRATION_URL';

const WEBHOOK_SECRET = 'whsec_local_stand_in_only';
const DAY = 86400;

function standIn(prefix) {
  const state = { sessions: [], subscriptions: new Map(), customers: 0, updates: [], requests: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const form = new URLSearchParams(body);
      const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
      const path = req.url.split('?')[0];
      state.requests.push({method:req.method,path});
      if (req.method === 'POST' && path === '/v1/customers') {
        state.customers += 1;
        return send(200, { id: `cus_${state.customers}`, object: 'customer' });
      }
      if (req.method === 'GET' && path.startsWith('/v1/customers/')) {
        if (state.onCustomerRetrieve) {
          try { await state.onCustomerRetrieve(); }
          catch (e) { return send(500, { error: { type:'api_error',message:String(e) } }); }
          return send(404, { error: {type:'invalid_request_error',code:'resource_missing',message:'Synthetic missing customer'} });
        }
        return send(200, { id: path.split('/').pop(), object: 'customer' });
      }
      if (req.method === 'POST' && path === '/v1/checkout/sessions') {
        const id = `cs_${prefix}_${state.sessions.length + 1}`;
        state.sessions.push({ id, form });
        return send(200, { id, object: 'checkout.session', url: `https://checkout.stripe.test/${id}` });
      }
      if (req.method === 'GET' && path.startsWith('/v1/subscriptions/')) {
        const sub = state.subscriptions.get(path.split('/').pop());
        return sub ? send(200, sub) : send(404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such subscription' } });
      }
      if (req.method === 'POST' && path.startsWith('/v1/subscriptions/')) {
        // A plan change: the stand-in records the new price and metadata on the stored subscription.
        const sub = state.subscriptions.get(path.split('/').pop());
        if (!sub) return send(404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such subscription' } });
        state.updates.push({ id: sub.id, form });
        sub.items.data[0].price = { id: form.get('items[0][price]') };
        sub.metadata = { ...sub.metadata, ...(form.get('metadata[planId]') ? { planId: form.get('metadata[planId]') } : {}) };
        return send(200, sub);
      }
      send(400, { error: { type: 'invalid_request_error', message: `stand-in has no ${req.method} ${path}` } });
    });
  });
  return { server, state };
}

/** A subscription in the pinned API's shape: no top-level period, the period on its item. */
function cloverSubscription(id, metadata, start, end, extra = {}) {
  return {
    id, object: 'subscription', status: 'active', cancel_at_period_end: false, metadata,
    items: { object: 'list', data: [{ id: `si_${id}`, object: 'subscription_item', current_period_start: start, current_period_end: end, price: { id: 'price_x' } }] },
    ...extra,
  };
}

test('Stripe subscription checkout, renewal and cancellation bind paid AI to the owner\'s business', { skip }, async (t) => {
  process.env.DATABASE_URL = URL_;
  process.env.JWT_SECRET = 'local-test-only-jwt-secret';
  process.env.STRIPE_TEST_STAND_IN = 'true';
  delete process.env.STRIPE_SECRET_KEY;

  const run = randomUUID().slice(0, 8);
  const { server, state } = standIn(run);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const [{ default: Stripe }, { default: express }, { default: jwt }, pg] = await Promise.all([
    import('stripe'), import('express'), import('jsonwebtoken'), import('pg'),
  ]);
  const service = await import('../../server/engines/payment/gateways/stripe/service.ts');
  const { stripeRouter } = await import('../../server/engines/payment/gateways/stripe/index.ts');
  const { registerUsersRoutes } = await import('../../server/routes/admin/users-routes.ts');
  const { PAID_PLAN_SQL } = await import('../../server/workforce/runtime/paid-plan-entitlement.ts');
  const { pool } = await import('../../server/db.ts');

  const stripe = new Stripe('sk_test_local_stand_in', { apiVersion: '2025-10-29.clover', host: '127.0.0.1', port, protocol: 'http', maxNetworkRetries: 0 });
  const db = new pg.default.Client({ connectionString: URL_ });
  await db.connect();

  t.after(async () => {
    service.useStripeClientForTests(null);
    await db.end();
    await pool.end();
    server.close();
  });

  // Gateway settings as the admin Stripe tab saves them (local placeholders, not keys).
  for (const [key, value] of [['stripe_secret_key', 'sk_test_local_stand_in'], ['stripe_publishable_key', 'pk_test_local_stand_in'],
    ['stripe_webhook_secret', WEBHOOK_SECRET], ['stripe_enabled', true], ['stripe_currency', 'AUD']]) {
    await db.query(`INSERT INTO global_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
  }
  service.useStripeClientForTests(stripe);

  const companyA = randomUUID(), companyB = randomUUID();
  const owner = randomUUID(), member = randomUUID(), twoBusinessOwner = randomUUID();
  for (const [id, email] of [[owner, `owner-${run}@example.test`], [member, `member-${run}@example.test`], [twoBusinessOwner, `two-${run}@example.test`]]) {
    await db.query(`INSERT INTO users (id, email, password, name) VALUES ($1, $2, 'x', 'Synthetic')`, [id, email]);
  }
  await db.query(`INSERT INTO companies (id, name) VALUES ($1, 'Synthetic A'), ($2, 'Synthetic B')`, [companyA, companyB]);
  await db.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ($1, $2, 'owner'), ($3, $2, 'member'), ($4, $2, 'owner'), ($4, $5, 'owner')`,
    [owner, companyA, member, twoBusinessOwner, companyB]);
  const plans = {};
  for (const [name, price] of [['assistant', '99.00'], ['agent_team', '249.00']]) {
    // The catalogue tier the #1089 work reads (plans.features.titan_zero_commercial.tier).
    const features = { titan_zero_commercial: { catalogue_version: '2026-12-19', tier: name, funding: 'managed', origin: 'native', currency: 'AUD' } };
    const r = await db.query(`INSERT INTO plans (name, display_name, description, monthly_price, stripe_monthly_price_id, is_active, features)
      VALUES ($1, $1, 'Synthetic plan', $2, $3, true, $4::jsonb) RETURNING id`, [`${name}_${run}`, price, `price_${name}_monthly`, JSON.stringify(features)]);
    plans[name] = r.rows[0].id;
  }
  // An own-key plan kept ready but not on sale (#1089), and an ordinary paid plan with no Titan Zero tier.
  {
    const features = { titan_zero_commercial: { catalogue_version: '2026-12-19', tier: 'assistant', funding: 'byok', origin: 'native', currency: 'AUD' } };
    const r = await db.query(`INSERT INTO plans (name, display_name, description, monthly_price, stripe_monthly_price_id, is_active, features)
      VALUES ($1, $1, 'Synthetic plan', '79.00', 'price_byok_monthly', false, $2::jsonb) RETURNING id`, [`byok_${run}`, JSON.stringify(features)]);
    plans.byokInactive = r.rows[0].id;
    const o = await db.query(`INSERT INTO plans (name, display_name, description, monthly_price, stripe_monthly_price_id, is_active)
      VALUES ($1, $1, 'Synthetic plan', '19.00', 'price_other_monthly', true) RETURNING id`, [`other_${run}`]);
    plans.untiered = o.rows[0].id;
  }

  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/stripe', stripeRouter);
  const http = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => http.close());
  const base = `http://127.0.0.1:${http.address().port}/api/stripe`;
  const token = (userId, companyId) => jwt.sign({ userId, role: 'user', companyId }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const post = (path, body, auth) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body),
  });
  let eventCount = 0;
  const webhook = async (type, object) => {
    eventCount += 1;
    const payload = JSON.stringify({ id: `evt_${eventCount}`, object: 'event', type, api_version: '2025-10-29.clover', data: { object } });
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
    return res.status;
  };
  const entitled = async (companyId) => {
    const r = await db.query(PAID_PLAN_SQL, [companyId, new Date()]);
    return r.rows[0].paid === true;
  };
  // The stricter company-bound rule the #1089 work adds (draft #1096): the subscription must name the business.
  const boundSql = PAID_PLAN_SQL.includes('s.company_id')
    ? PAID_PLAN_SQL
    : PAID_PLAN_SQL.replace('JOIN public.user_subscriptions s ON s.user_id = m.user_id', 'JOIN public.user_subscriptions s ON s.user_id = m.user_id AND s.company_id = m.company_id');
  const entitledBound = async (companyId) => (await db.query(boundSql, [companyId, new Date()])).rows[0].paid === true;
  // The level the Front Desk plugin is told for the business (tzfd-entitlements) and checks before paid AI.
  const fdLevel = async (companyId) => (await db.query(`SELECT plan_level FROM tzfd_company_plans WHERE company_id = $1`, [companyId])).rows[0]?.plan_level ?? 'free';
  const row = async (userId) => (await db.query(`SELECT status, company_id::text AS company_id, plan_id, stripe_subscription_id, current_period_end, cancel_at_period_end FROM user_subscriptions WHERE user_id = $1`, [userId])).rows[0];
  const now = Math.floor(Date.now() / 1000);

  await t.test('a member who is not the owner cannot buy a plan for the business', async () => {
    const res = await post('/create-checkout-session', { type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly' }, token(member, companyA));
    assert.equal(res.status, 403);
    assert.equal(state.sessions.length, 0);
    assert.equal(state.requests.length, 0, 'no provider calls for nonowner');
  });

  await t.test('checkout needs a signed-in business', async () => {
    const res = await post('/create-checkout-session', { type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly' }, token(owner, undefined));
    assert.equal(res.status, 403);
    assert.equal(state.requests.length,0);
  });

  await t.test('foreign, inactive, malformed and closed BYOK requests reach no provider endpoint',async()=>{
    for(const [body,auth,status] of [
      [{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(owner,companyB),403],
      [{type:'subscription',planId:plans.byokInactive,billingPeriod:'monthly'},token(owner,companyA),409],
      [{type:'subscription',planId:plans.assistant,billingPeriod:'yearly'},token(owner,companyA),409],
      [{type:'subscription',planId:plans.assistant,billingPeriod:'weekly'},token(owner,companyA),400],
      [{type:'subscription',planId:randomUUID(),billingPeriod:'monthly'},token(owner,companyA),404],
      [{type:'subscription',billingPeriod:'monthly'},token(owner,companyA),400],
    ]){
      const result=await post('/create-checkout-session',body,auth);assert.equal(result.status,status,await result.clone().text());
    }
    // Do not trust a wrongly activated BYOK catalogue entry as sales authority.
    await db.query("UPDATE plans SET is_active=true WHERE id=$1",[plans.byokInactive]);
    try{assert.equal((await post('/create-checkout-session',{type:'subscription',planId:plans.byokInactive,billingPeriod:'monthly'},token(owner,companyA))).status,409);}
    finally{await db.query("UPDATE plans SET is_active=false WHERE id=$1",[plans.byokInactive]);}
    assert.equal(state.requests.length,0);assert.equal(state.customers,0);
  });

  await t.test('pending and blocked plugin checkout holds the company and payer before any native Stripe calls',async()=>{
    const intent=randomUUID();
    await db.query(`INSERT INTO tzfd_plugin_checkout_intents(id,company_id,actor_id,connection_id,pairing_revision,request_id,tier,plan_id,price_id,amount_cents)
      VALUES($1,$2,$3,$4,'1.0',$5,'assistant',$6,'price_plugin_fixture',7900)`,[intent,companyA,owner,randomUUID(),randomUUID(),plans.byokInactive]);
    try{
      for(const [actor,company] of [[owner,companyA],[twoBusinessOwner,companyA]]){
        assert.equal((await post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(actor,company))).status,409);
      }
      await db.query("UPDATE tzfd_plugin_checkout_intents SET actor_id=$2 WHERE id=$1",[intent,twoBusinessOwner]);
      assert.equal((await post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(twoBusinessOwner,companyB))).status,409,'same payer pending for another company cannot start a second checkout');
      await db.query("UPDATE tzfd_plugin_checkout_intents SET state='blocked' WHERE id=$1",[intent]);
      assert.equal((await post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(owner,companyA))).status,409);
      assert.equal(state.requests.length,0);
    }finally{await db.query("DELETE FROM tzfd_plugin_checkout_intents WHERE id=$1",[intent]);}
  });

  await t.test('payer with an existing paid subscription in another owned company cannot create another session',async()=>{
    const existing=(await db.query("INSERT INTO user_subscriptions(user_id,plan_id,status,current_period_end,company_id) VALUES($1,$2,'active',now()+interval '30 days',$3) RETURNING id",[twoBusinessOwner,plans.assistant,companyB])).rows[0].id;
    try{
      assert.equal((await post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(twoBusinessOwner,companyA))).status,409);
      assert.equal(state.requests.length,0);
    }finally{await db.query('DELETE FROM user_subscriptions WHERE id=$1',[existing]);}
  });

  await t.test('admission reads current owner and active plan after real company lock waits',async()=>{
    const before=state.requests.length;
    async function blocked(change){
      await db.query('BEGIN');
      try{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,710))',[companyA]);
        const response=post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(owner,companyA));
        let waiting=false;
        for(let i=0;i<100;i++){
          waiting=(await pool.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory') AS waiting")).rows[0].waiting;
          if(waiting)break;await new Promise(r=>setTimeout(r,20));
        }
        assert.equal(waiting,true);await change();await db.query('COMMIT');return await response;
      }finally{await db.query('ROLLBACK');}
    }
    const inactive=await blocked(()=>db.query('UPDATE plans SET is_active=false WHERE id=$1',[plans.assistant]));
    assert.equal(inactive.status,409);
    await db.query('UPDATE plans SET is_active=true WHERE id=$1',[plans.assistant]);
    const revoked=await blocked(()=>db.query("UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",[owner,companyA]));
    assert.equal(revoked.status,403);
    await db.query("UPDATE user_company_memberships SET role='owner' WHERE user_id=$1 AND company_id=$2",[owner,companyA]);
    assert.equal(state.requests.length,before,'no provider calls for post-wait revoked plan or role');
  });

  await t.test('missing customer cannot create after owner revocation or same-price-ID plan change or gateway closure',async()=>{
    const oldRequests=state.requests.length,oldCustomers=state.customers,oldSessions=state.sessions.length;
    const mutateRole=()=>db.query("UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",[owner,companyA]);
    const resetRole=()=>db.query("UPDATE user_company_memberships SET role='owner' WHERE user_id=$1 AND company_id=$2",[owner,companyA]);
    const mutatePlan=()=>db.query("UPDATE plans SET monthly_price=249,features=jsonb_set(features,'{titan_zero_commercial,tier}',to_jsonb('agent_team'::text)) WHERE id=$1",[plans.assistant]);
    const resetPlan=()=>db.query("UPDATE plans SET monthly_price=99,features=jsonb_set(features,'{titan_zero_commercial,tier}',to_jsonb('assistant'::text)) WHERE id=$1",[plans.assistant]);
    const gateway=(value)=>db.query("UPDATE global_settings SET value=$1::jsonb WHERE key='stripe_enabled'",[JSON.stringify(value)]);
    for(const [change,reset,status] of [[mutateRole,resetRole,403],[mutatePlan,resetPlan,409],[()=>gateway(false),()=>gateway(true),409]]){
      await db.query("UPDATE users SET stripe_customer_id='cus_missing_synthetic' WHERE id=$1",[owner]);
      state.onCustomerRetrieve=change;
      try{
        const response=await post('/create-checkout-session',{type:'subscription',planId:plans.assistant,billingPeriod:'monthly'},token(owner,companyA));
        assert.equal(response.status,status,await response.clone().text());
        assert.equal(state.customers,oldCustomers);assert.equal(state.sessions.length,oldSessions);
      }finally{state.onCustomerRetrieve=undefined;await reset();await db.query("UPDATE users SET stripe_customer_id=NULL WHERE id=$1",[owner]);}
    }
    assert.deepEqual(state.requests.slice(oldRequests),Array(3).fill({method:'GET',path:'/v1/customers/cus_missing_synthetic'}));
    // Keep earlier independent no-provider assertions isolated from this intentional GET fixture.
    state.requests.splice(oldRequests);
  });

  await t.test('a known zero-price Free record is not a duplicate paid subscription',async()=>{
    // Real schema can already ship a Free plan; reuse it or make a fixture-only one.
    let free=(await db.query("SELECT id FROM plans WHERE lower(name)='free' AND monthly_price=0 AND COALESCE(yearly_price,0)=0 LIMIT 1")).rows[0]?.id;
    if(!free)free=(await db.query("INSERT INTO plans(name,display_name,description,monthly_price,is_active) VALUES('free','Free','Synthetic Free',0,true) RETURNING id")).rows[0].id;
    const row=(await db.query("INSERT INTO user_subscriptions(user_id,plan_id,status,current_period_end,company_id) VALUES($1,$2,'active',now()+interval '30 days',$3) RETURNING id",[owner,free,companyA])).rows[0].id;
    try{
      const {prepareNativeStripeCheckout}=await import('../../server/services/membership-service.ts');
      const admitted=await prepareNativeStripeCheckout(companyA,owner,plans.assistant,'monthly');
      assert.equal(admitted.priceId,'price_assistant_monthly');assert.equal(state.requests.length,0);
    }finally{await db.query('DELETE FROM user_subscriptions WHERE id=$1',[row]);}
  });

  await t.test('the owner gets a Stripe checkout for the Assistant plan, tagged with their business', async () => {
    await db.query("UPDATE users SET stripe_customer_id='cus_missing_synthetic' WHERE id=$1",[owner]);
    state.onCustomerRetrieve=async()=>{};
    const res = await post('/create-checkout-session', { type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly' }, token(owner, companyA));
    state.onCustomerRetrieve=undefined;
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(state.customers,1,'valid unchanged plan replaces missing customer once');
    assert.match((await res.json()).url, /^https:\/\/checkout\.stripe\.test\//);
    const { form } = state.sessions.at(-1);
    assert.equal(form.get('mode'), 'subscription');
    assert.equal(form.get('line_items[0][price]'), 'price_assistant_monthly');
    assert.equal(form.get('metadata[companyId]'), companyA);
    assert.equal(form.get('subscription_data[metadata][companyId]'), companyA);
    assert.equal(form.get('subscription_data[metadata][userId]'), owner);
    assert.equal(await entitled(companyA), false, 'no paid AI before payment');
  });

  const metaA = { userId: owner, planId: plans.assistant, companyId: companyA };
  await t.test('payment completes: the subscription is active, bound to the business, with Stripe\'s period', async () => {
    state.subscriptions.set(`sub_${run}_A1`, cloverSubscription(`sub_${run}_A1`, metaA, now, now + 30 * DAY));
    const status = await webhook('checkout.session.completed', {
      id: `cs_${run}_test_1`, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: `sub_${run}_A1`,
      amount_total: 9900, metadata: { userId: owner, type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly', companyId: companyA },
    });
    assert.equal(status, 200);
    const sub = await row(owner);
    assert.equal(sub.status, 'active');
    assert.equal(sub.company_id, companyA);
    assert.equal(sub.stripe_subscription_id, `sub_${run}_A1`);
    assert.equal(Math.round(new Date(sub.current_period_end).getTime() / 1000), now + 30 * DAY);
    assert.equal(await entitled(companyA), true);
    assert.equal(await entitledBound(companyA), true, 'passes the company-bound rule too');
    assert.equal(await entitledBound(companyB), false, 'another business gets nothing');
    assert.equal(await fdLevel(companyA), 'assistant', 'a paired plugin site gets the Assistant plan');
    assert.equal(await fdLevel(companyB), 'free');
  });

  await t.test('the same checkout event delivered twice changes nothing', async () => {
    const before = await row(owner);
    const status = await webhook('checkout.session.completed', {
      id: `cs_${run}_test_1`, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: `sub_${run}_A1`,
      amount_total: 9900, metadata: { userId: owner, type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly', companyId: companyA },
    });
    assert.equal(status, 200);
    assert.deepEqual(await row(owner), before);
    const tx = await db.query(`SELECT count(*)::int AS n FROM payment_transactions WHERE user_id = $1`, [owner]);
    assert.equal(tx.rows[0].n, 1);
  });

  await t.test('a monthly renewal moves the period forward from the invoice\'s subscription', async () => {
    state.subscriptions.set(`sub_${run}_A1`, cloverSubscription(`sub_${run}_A1`, metaA, now + 30 * DAY, now + 60 * DAY));
    const status = await webhook('invoice.payment_succeeded', {
      id: `in_${run}_renew_1`, object: 'invoice', billing_reason: 'subscription_cycle', amount_paid: 9900,
      parent: { type: 'subscription_details', subscription_details: { subscription: `sub_${run}_A1`, metadata: metaA } },
    });
    assert.equal(status, 200);
    const sub = await row(owner);
    assert.equal(Math.round(new Date(sub.current_period_end).getTime() / 1000), now + 60 * DAY);
    assert.equal(sub.status, 'active');
  });

  await t.test('the same renewal delivered twice records one payment', async () => {
    const count = async () => (await db.query(`SELECT count(*)::int AS n FROM payment_transactions WHERE user_id = $1`, [owner])).rows[0].n;
    const before = await count();
    assert.equal(await webhook('invoice.payment_succeeded', {
      id: `in_${run}_renew_1`, object: 'invoice', billing_reason: 'subscription_cycle', amount_paid: 9900,
      parent: { type: 'subscription_details', subscription_details: { subscription: `sub_${run}_A1`, metadata: metaA } },
    }), 200);
    assert.equal(await count(), before);
  });

  await t.test('turning off auto-renew keeps the paid period instead of ending it now', async () => {
    const status = await webhook('customer.subscription.updated',
      cloverSubscription(`sub_${run}_A1`, metaA, now + 30 * DAY, now + 60 * DAY, { cancel_at_period_end: true }));
    assert.equal(status, 200);
    const sub = await row(owner);
    assert.equal(sub.cancel_at_period_end, true);
    assert.equal(Math.round(new Date(sub.current_period_end).getTime() / 1000), now + 60 * DAY);
    assert.equal(await entitled(companyA), true);
  });

  await t.test('an older Stripe subscription ending or failing does not touch the current plan', async () => {
    state.subscriptions.set(`sub_${run}_OLD`, cloverSubscription(`sub_${run}_OLD`, metaA, now - 60 * DAY, now - 30 * DAY));
    assert.equal(await webhook('customer.subscription.deleted', cloverSubscription(`sub_${run}_OLD`, metaA, now - 60 * DAY, now - 30 * DAY)), 200);
    assert.equal(await webhook('invoice.payment_failed', { id: `in_${run}_old`, object: 'invoice', amount_due: 9900, parent: { subscription_details: { subscription: `sub_${run}_OLD` } } }), 200);
    assert.equal((await row(owner)).status, 'active');
    assert.equal(await entitled(companyA), true);
  });

  await t.test('a failed renewal payment pauses paid AI, and a later successful retry restores it', async () => {
    assert.equal(await webhook('invoice.payment_failed', { id: `in_${run}_fail`, object: 'invoice', amount_due: 9900, parent: { subscription_details: { subscription: `sub_${run}_A1` } } }), 200);
    assert.equal((await row(owner)).status, 'past_due');
    assert.equal(await entitled(companyA), false);
    assert.equal(await fdLevel(companyA), 'free');
    assert.equal(await webhook('invoice.payment_succeeded', {
      id: `in_${run}_retry`, object: 'invoice', billing_reason: 'subscription_cycle', amount_paid: 9900, parent: { subscription_details: { subscription: `sub_${run}_A1` } },
    }), 200);
    assert.equal((await row(owner)).status, 'active');
    assert.equal(await entitled(companyA), true);
    assert.equal(await fdLevel(companyA), 'assistant');
  });

  await t.test('an existing native paid plan cannot be bought twice or bypassed by another owner',async()=>{
    const before=state.requests.length;
    for(const who of [owner,twoBusinessOwner]){
      const result=await post('/create-checkout-session',{type:'subscription',planId:plans.agent_team,billingPeriod:'monthly'},token(who,companyA));
      assert.equal(result.status,409,await result.clone().text());
    }
    assert.equal(state.requests.length,before);
  });

  await t.test('cancelling the subscription ends paid AI', async () => {
    assert.equal(await webhook('customer.subscription.deleted', cloverSubscription(`sub_${run}_A1`, metaA, now + 30 * DAY, now + 60 * DAY, { status: 'canceled' })), 200);
    assert.equal((await row(owner)).status, 'cancelled');
    assert.equal(await entitled(companyA), false);
    assert.equal(await fdLevel(companyA), 'free');
  });

  await t.test('buying the Agent Team plan later replaces the Assistant plan on the same business', async () => {
    const res = await post('/create-checkout-session', { type: 'subscription', planId: plans.agent_team, billingPeriod: 'monthly' }, token(owner, companyA));
    assert.equal(res.status, 200);
    assert.equal(state.sessions.at(-1).form.get('line_items[0][price]'), 'price_agent_team_monthly');
    const meta = { userId: owner, planId: plans.agent_team, companyId: companyA };
    state.subscriptions.set(`sub_${run}_T1`, cloverSubscription(`sub_${run}_T1`, meta, now, now + 30 * DAY));
    assert.equal(await webhook('checkout.session.completed', {
      id: state.sessions.at(-1).id, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: `sub_${run}_T1`, amount_total: 24900,
      metadata: { userId: owner, type: 'subscription', planId: plans.agent_team, billingPeriod: 'monthly', companyId: companyA },
    }), 200);
    const sub = await row(owner);
    assert.equal(sub.plan_id, plans.agent_team);
    assert.equal(sub.stripe_subscription_id, `sub_${run}_T1`);
    assert.equal(sub.company_id, companyA);
    assert.equal(await entitledBound(companyA), true);
    assert.equal(await fdLevel(companyA), 'agent_team', 'the plugin gets Agent Teams too');
  });

  await t.test('changing plan to Assistant moves a paired plugin site to Assistant at once, not at renewal', async () => {
    const res = await post('/change-plan', { newPlanId: plans.assistant, billingPeriod: 'monthly' }, token(owner, companyA));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(state.updates.at(-1).form.get('items[0][price]'), 'price_assistant_monthly');
    assert.equal((await row(owner)).plan_id, plans.assistant);
    assert.equal(await fdLevel(companyA), 'assistant', 'no Agent Teams left on the plugin after a downgrade');
  });

  await t.test('a plan that is not on sale cannot be switched to', async () => {
    const updates = state.updates.length;
    const res = await post('/change-plan', { newPlanId: plans.byokInactive, billingPeriod: 'monthly' }, token(owner, companyA));
    assert.equal(res.status, 404);
    assert.equal(state.updates.length, updates, 'Stripe is not asked to change the price');
    assert.equal((await row(owner)).plan_id, plans.assistant);
    assert.equal(await fdLevel(companyA), 'assistant');
  });

  await t.test('switching to a paid plan without a Titan Zero tier takes the plugin back to free', async () => {
    assert.equal((await post('/change-plan', { newPlanId: plans.untiered, billingPeriod: 'monthly' }, token(owner, companyA))).status, 200);
    assert.equal(await fdLevel(companyA), 'free');
  });

  await t.test('changing plan back to Agent Teams gives the plugin Agent Teams at once', async () => {
    assert.equal((await post('/change-plan', { newPlanId: plans.agent_team, billingPeriod: 'monthly' }, token(owner, companyA))).status, 200);
    assert.equal((await row(owner)).plan_id, plans.agent_team);
    assert.equal(await fdLevel(companyA), 'agent_team');
  });

  await t.test('a cancellation never lowers a Front Desk level an admin set by hand', async () => {
    await db.query(`UPDATE tzfd_company_plans SET plan_level = 'agent_team', updated_by = 'admin-pilot' WHERE company_id = $1`, [companyA]);
    const meta = { userId: owner, planId: plans.agent_team, companyId: companyA };
    assert.equal(await webhook('customer.subscription.deleted', cloverSubscription(`sub_${run}_T1`, meta, now, now + 30 * DAY, { status: 'canceled' })), 200);
    assert.equal((await row(owner)).status, 'cancelled');
    assert.equal(await fdLevel(companyA), 'agent_team');
  });

  await t.test('a checkout whose buyer no longer owns the business is saved without a business', async () => {
    const meta = { userId: twoBusinessOwner, planId: plans.assistant, companyId: randomUUID() };
    state.subscriptions.set(`sub_${run}_X`, cloverSubscription(`sub_${run}_X`, meta, now, now + 30 * DAY));
    assert.equal(await webhook('checkout.session.completed', {
      id: `cs_${run}_test_x`, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: `sub_${run}_X`, amount_total: 9900,
      metadata: { userId: twoBusinessOwner, type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly', companyId: meta.companyId },
    }), 200);
    assert.equal((await row(twoBusinessOwner)).company_id, null);
    assert.equal(await entitledBound(companyB), false);
  });

  await t.test('a Stripe subscription with no billing period is refused, not given a guessed one', async () => {
    const lone = randomUUID();
    await db.query(`INSERT INTO users (id, email, password, name) VALUES ($1, $2, 'x', 'Synthetic')`, [lone, `lone-${run}@example.test`]);
    state.subscriptions.set(`sub_${run}_NOPERIOD`, { id: `sub_${run}_NOPERIOD`, object: 'subscription', status: 'active', metadata: { userId: lone }, items: { object: 'list', data: [] } });
    assert.equal(await webhook('checkout.session.completed', {
      id: `cs_${run}_np`, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: `sub_${run}_NOPERIOD`, amount_total: 9900,
      metadata: { userId: lone, type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly' },
    }), 200);
    assert.equal(await row(lone), undefined);
  });

  await t.test('the admin manual plan switch binds the owner\'s only business, and none for an owner of two', async () => {
    const admin = express.Router();
    admin.use((req, _res, next) => { req.isAdmin = true; next(); });
    registerUsersRoutes(admin);
    const adminApp = express();
    adminApp.use(express.json());
    adminApp.use('/api/admin', admin);
    const srv = await new Promise((r) => { const s = adminApp.listen(0, '127.0.0.1', () => r(s)); });
    try {
      const solo = randomUUID(), companyC = randomUUID();
      await db.query(`INSERT INTO companies (id, name) VALUES ($1, 'Synthetic C')`, [companyC]);
      await db.query(`INSERT INTO users (id, email, password, name) VALUES ($1, $2, 'x', 'Synthetic')`, [solo, `solo-${run}@example.test`]);
      await db.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ($1, $2, 'owner')`, [solo, companyC]);
      const patch = (userId) => fetch(`http://127.0.0.1:${srv.address().port}/api/admin/users/${userId}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planType: `assistant_${run}` }),
      });
      assert.equal((await patch(solo)).status, 200);
      assert.equal((await row(solo)).company_id, companyC);
      assert.equal((await row(solo)).status, 'active');
      assert.equal(await entitledBound(companyC), true);
      assert.equal(await fdLevel(companyC), 'assistant', 'the plugin level follows the manual switch');

      assert.equal((await patch(twoBusinessOwner)).status, 200);
      assert.equal((await row(twoBusinessOwner)).company_id, null, 'owner of two businesses: no guess');
    } finally {
      srv.close();
    }
  });

  await t.test('one active plan per business: a plugin-bought plan or another owner\'s plan blocks a second checkout', async () => {
    const companyD = randomUUID(), buyer = randomUUID(), coOwner = randomUUID();
    await db.query(`INSERT INTO companies (id, name) VALUES ($1, 'Synthetic D')`, [companyD]);
    for (const [id, email] of [[buyer, `d-buyer-${run}@example.test`], [coOwner, `d-co-${run}@example.test`]]) {
      await db.query(`INSERT INTO users (id, email, password, name) VALUES ($1, $2, 'x', 'Synthetic')`, [id, email]);
      await db.query(`INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ($1, $2, 'owner')`, [id, companyD]);
    }
    const pluginFeatures = { titan_zero_commercial: { catalogue_version: '2026-12-19', tier: 'assistant', funding: 'byok', origin: 'plugin', currency: 'AUD' } };
    const pluginPlan = (await db.query(`INSERT INTO plans (name, display_name, description, monthly_price, stripe_monthly_price_id, is_active, features)
      VALUES ($1, $1, 'Synthetic plan', '79.00', 'price_plugin_monthly', true, $2::jsonb) RETURNING id`, [`plugin_${run}`, JSON.stringify(pluginFeatures)])).rows[0].id;
    const sub = (await db.query(`INSERT INTO user_subscriptions (user_id, plan_id, status, current_period_end, company_id)
      VALUES ($1, $2, 'active', now() + interval '30 days', $3::uuid) RETURNING id`, [buyer, pluginPlan, companyD])).rows[0].id;
    const sessions = state.sessions.length;
    for (const who of [buyer, coOwner]) {
      const res = await post('/create-checkout-session', { type: 'subscription', planId: plans.assistant, billingPeriod: 'monthly' }, token(who, companyD));
      assert.equal(res.status, 409, await res.clone().text());
    }
    assert.equal(state.sessions.length, sessions, 'no Stripe checkout was started');
    // Existing app plans must use change-plan/cancellation, not a second checkout.
    const providerCalls=state.requests.length;
    await db.query(`UPDATE user_subscriptions SET plan_id = $2 WHERE id = $1`, [sub, plans.assistant]);
    assert.equal((await post('/create-checkout-session', { type: 'subscription', planId: plans.agent_team, billingPeriod: 'monthly' }, token(buyer, companyD))).status, 409);
    assert.equal(state.requests.length,providerCalls);
    assert.equal((await post('/create-checkout-session', { type: 'subscription', planId: plans.agent_team, billingPeriod: 'monthly' }, token(coOwner, companyD))).status, 409, 'another owner still cannot add a second plan');
  });

  await t.test('an unsigned or wrongly signed webhook is rejected', async () => {
    const payload = JSON.stringify({ id: 'evt_forged', object: 'event', type: 'checkout.session.completed', data: { object: {} } });
    const forged = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_wrong' });
    const res = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': forged }, body: payload });
    assert.equal(res.status, 400);
  });
});
