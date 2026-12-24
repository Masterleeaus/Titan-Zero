// #710 / #1089: route-to-transport proof for the production commercial path. The Assistant runtime is built
// exactly as production startup builds it (createCommercialRuntimeConfig + commercialDraftEnvironment), the real
// Assistant route is mounted, the company grant and owner budget are real 0077 rows, and the BYOK key sits in the
// real encrypted connector vault. Only the provider transport is synthetic, and it counts every call.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRET_ENV = { CHATBOT_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') };
// The approved Assistant rows from docs/WORKFORCE_MODEL_PROVIDER.md (#474, 20 December 2026).
const ASSISTANT_ROWS = [
  { domain: 'assistant', action: 'general_reply', field: 'question', maxInputTokens: 2000, maxOutputTokens: 300, maxTotalTokens: 2300 },
  { domain: 'assistant', action: 'draft', field: 'text', maxInputTokens: 1500, maxOutputTokens: 400, maxTotalTokens: 1900 },
  { domain: 'front_desk', action: 'draft', field: 'response', maxInputTokens: 2000, maxOutputTokens: 256, maxTotalTokens: 2256 },
];
const meta = (funding, origin = 'native', tier = 'assistant') =>
  ({ titan_zero_commercial: { catalogue_version: '2026-12-19', tier, funding, origin, currency: 'AUD' } });

test('production commercial Assistant: managed and BYOK reach transport with their own key; missing grant, budget, key, invalid funding or expired grant and exhausted shared cap never do', { skip: enabled ? false : 'requires disposable PostgreSQL' }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url }), pool = new pg.Pool({ connectionString: scratch.url, max: 5 });
  let server;
  const { default: express } = await import('express');
  const { composeWorkforceRuntime, setActiveWorkforceRuntime, resetCompanySweepsForTests } = await import('../../server/workforce/runtime/compose.ts');
  const { createPgRunStore } = await import('../../server/workforce/runtime/pg-store.ts');
  const { buildModelDraft } = await import('../../server/workforce/runtime/model-draft-config.ts');
  const { createCommercialRuntimeConfig, commercialDraftEnvironment, COMMERCIAL_OPENAI_CONNECTOR } = await import('../../server/workforce/runtime/commercial-runtime-config.ts');
  const { createPaidPlanEntitlement } = await import('../../server/workforce/runtime/paid-plan-entitlement.ts');
  const { createCompanyAiBudgetStore } = await import('../../server/workforce/runtime/company-ai-budget.ts');
  const { customerAccess, CUSTOMER_MEMBERSHIP_SQL } = await import('../../server/routes/core/customer-access.ts');
  const { registerAssistantReadRoutes } = await import('../../server/routes/core/assistant-read-routes.ts');
  const { customerCountDefinition, readCustomerCount } = await import('../../server/intelligence/assistant-customer-read.ts');
  const { createControlState } = await import('../../server/workforce/runtime/controls.ts');
  const { createSecretBox } = await import('../../server/modules/chatbot/secrets/secret-box.ts');
  const { createPostgresConnectorStores } = await import('../../server/connectors/postgres-stores.ts');
  const { CredentialVault } = await import('../../server/connectors/vault/credential-vault.ts');
  try {
    await db.connect(); await ensureRestrictedRole(db);
    await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid,user_id varchar,action text,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());");
    await db.query(readMigration('0017_user_company_memberships'));
    await db.query(readMigration('0041_company_invitations'));
    await db.query(readMigration('0044_clients_properties'));
    await db.query(readMigration('0050_business_api_authority'));
    const parity = readMigration('0055_fresh_install_schema_parity');
    const start = parity.indexOf('CREATE TABLE IF NOT EXISTS public.workforce_runs (');
    const end = parity.indexOf('-- 3. Conversation store columns', start);
    assert.ok(start >= 0 && end > start); await db.query(parity.slice(start, end));
    // The same tenant boundary 0055 gives these tables later in its file: the production token policy reads the
    // persisted run and its creation audit as desk_app.
    for (const t of ['workforce_runs', 'workforce_audit_events']) {
      await db.query(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;
        CREATE POLICY ${t}_tenant_boundary ON public.${t} FOR ALL TO desk_app USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid) WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO desk_app;`);
    }
    await db.query(readMigration('0057_workforce_model_budget'));
    await db.query(readMigration('0076_workforce_model_budget_pool'));
    await db.query("CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL DEFAULT true,features jsonb);CREATE TABLE user_subscriptions(id varchar PRIMARY KEY,user_id varchar NOT NULL,plan_id varchar NOT NULL,status text NOT NULL,current_period_start timestamp NOT NULL,current_period_end timestamp NOT NULL,company_id uuid);");
    await db.query(readMigration('0077_company_ai_monthly_budget'));
    await db.query(readMigration('0034_connectors'));
    await db.query(readMigration('0030_tzfd_site_connections'));
    await db.query(readMigration('0044a_audit_company_scope'));
    await db.query(readMigration('0073_tzfd_paid_site_grants'));
    await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')", [A, B]);
    await db.query("INSERT INTO users(id) VALUES('owner-a'),('owner-b')");
    await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('owner-a',$1,'owner'),('owner-b',$2,'owner')", [A, B]);
    await db.query("INSERT INTO plans VALUES('managed','Assistant managed',99,990,true,$1),('byok','Assistant BYOK',79,790,true,$2),('plugin','Assistant managed plugin',99,990,true,$3),('pluginbyok','Assistant BYOK plugin',79,790,true,$4)",
      [meta('managed'), meta('byok'), meta('managed', 'plugin'), meta('byok', 'plugin')]);
    const subscribe = (id, user, plan, co) => db.query("INSERT INTO user_subscriptions VALUES($1,$2,$3,'active',now()-interval '1 day',now()+interval '30 days',$4)", [id, user, plan, co]);
    const setPlan = (id, plan) => db.query('UPDATE user_subscriptions SET plan_id=$2 WHERE id=$1', [id, plan]);

    const env = {
      ...SECRET_ENV,
      WORKFORCE_MODEL_ENABLED: 'true', WORKFORCE_OPENAI_MODEL: 'approved',
      // A test price of one A$ micro per token keeps the arithmetic visible.
      WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION: '1000000', WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION: '1000000',
      WORKFORCE_MODEL_MAX_RUN_TOKENS: '5000', WORKFORCE_MODEL_MAX_RUN_MICROS: '5000',
      WORKFORCE_MODEL_PRICE_CURRENCY: 'AUD', WORKFORCE_MODEL_PRICE_REVISION: 'test-price-1',
      WORKFORCE_MODEL_DOMAIN_POLICY_JSON: JSON.stringify(ASSISTANT_ROWS), WORKFORCE_MODEL_DOMAIN_POLICY_REVISION: 'test-policy-1',
      // Owner decision 22 December 2026: A$20 Assistant / A$50 Agent Teams managed ceiling.
      WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS: '20000000', WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS: '50000000',
      WORKFORCE_MANAGED_OPENAI_API_KEY: 'titan-managed-key',
      // A global key in the environment must never be used in commercial mode.
      WORKFORCE_OPENAI_API_KEY: 'global-key-must-not-be-used',
    };
    const sent = [];
    let mode = 'success';
    const commercialRuntime = createCommercialRuntimeConfig(env, pool);
    assert.ok(commercialRuntime, 'explicit commercial settings build the production config');
    const entitlement = createPaidPlanEntitlement({ db: pool });
    const built = buildModelDraft(commercialDraftEnvironment(env), {
      ...commercialRuntime, pool, entitlement,
      redact: (_co, text) => text.replaceAll('secret', '[redacted]'),
      authorizeActor: async (co, actor) => { const rows = (await pool.query(CUSTOMER_MEMBERSHIP_SQL, [actor, co])).rows; return rows.length === 1 && ['owner', 'admin', 'member'].includes(rows[0].role); },
      async fetch(url, options) {
        assert.equal(url, 'https://api.openai.com/v1/chat/completions');
        const body = JSON.parse(options.body);
        sent.push({ key: options.headers.Authorization, text: body.messages[1].content, max: body.max_completion_tokens });
        if (mode === 'outage') return new Response(null, { status: 503 });
        return Response.json({ usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }, choices: [{ finish_reason: 'stop', message: { content: 'a [redacted] reply' } }] });
      },
    });
    assert.equal(built.ok, true);
    assert.equal(built.draft.env.WORKFORCE_OPENAI_API_KEY, undefined);
    const store = createPgRunStore(pool); resetCompanySweepsForTests();
    const runtime = composeWorkforceRuntime({
      store, catalogue: new Map(), modelDraft: built.draft, redact: value => value, controls: { state: () => createControlState() },
      approvalService: { async gateAction() { throw Error('unexpected approval'); }, async getApproval() { return null; }, async markExecuted() { return null; } },
      readStore: { async listBookings() { return []; }, async getBooking() { return null; }, async listInvoices() { return []; }, async getInvoice() { return null; }, async listPayments() { return []; } },
    });
    setActiveWorkforceRuntime(runtime);
    runtime.registry.register(customerCountDefinition((co, actor) => withTenant(pool, co, client => readCustomerCount(client, co, actor), { appRole: 'desk_app' })));
    const { createFrontDeskService } = await import('../../server/infrastructure/front-desk/service.ts');
    const { createPostgresFrontDeskStore } = await import('../../server/infrastructure/front-desk/store-pg.ts');
    const { createPaidSiteGrantStore } = await import('../../server/infrastructure/front-desk/paid-grant-store.ts');
    const { createPluginCommercialEntitlement } = await import('../../server/infrastructure/front-desk/plugin-commercial-entitlement.ts');
    const { dispatchPaidFrontDesk } = await import('../../server/infrastructure/front-desk/paid-dispatch.ts');
    const { sign, AI_CONTRACT, CONSENT_VERSION } = await import('../../server/infrastructure/front-desk/contract.ts');
    const tenant = (co, fn) => withTenant(pool, co, fn, {appRole:'desk_app'});
    const grants = createPaidSiteGrantStore(tenant);
    const siteStore = createPostgresFrontDeskStore({pool, inTenant:tenant});
    const service = createFrontDeskService({store:siteStore, crypto:{encrypt:x=>x,decrypt:x=>x}, model:null,
      featureEndpoint:'https://example.invalid', paidAccess:createPluginCommercialEntitlement(pool), paidGrantRevision:grants.allowedGeneration, paidDispatch:dispatchPaidFrontDesk});
    const app = express();
    app.post('/api/tzfd/v1/ai', express.raw({type:'application/json'}), async (req,res)=>{
      const answer=await service.handleAi(req.body,req.headers);
      res.status(answer.status).set(answer.headers).send(answer.body);
    });
    app.use(express.json());
    registerAssistantReadRoutes(app, { registry: runtime.registry, authenticate(req, res, next) {
      const token = req.headers.authorization;
      if (!['a', 'b'].includes(token)) return res.sendStatus(401);
      req.userId = token === 'b' ? 'owner-b' : 'owner-a'; req.user = { id: req.userId, companyId: token === 'a' ? A : B }; next();
    }, requireMember: customerAccess(pool) });
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const ask = async (text, token = 'a') => {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read', { method: 'POST', headers: { authorization: token, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const draft = 'draft a secret reply';
    const budgets = createCompanyAiBudgetStore(pool);
    const receipts = async co => (await db.query("SELECT outcome,accounted_micros::text AS micros FROM workforce_model_budget WHERE company_id=$1 ORDER BY created_at,settled_at", [co])).rows;

    // 1. No subscription, then a subscription but no owner budget: refused before any transport.
    assert.deepEqual((await ask(draft)).body.data, { kind: 'unsupported' }, 'no plan gives the usual paid-plan answer, not an error');
    await subscribe('sub-a', 'owner-a', 'managed', A);
    assert.equal((await ask(draft)).status, 503);
    assert.equal(sent.length, 0);
    // Deterministic reads keep working throughout.
    assert.equal((await ask('customer count')).status, 200);

    // 2. Owner sets a monthly cap. Managed funding sends with Titan's managed key only, and a priced receipt is kept.
    await budgets.set(A, 'owner-a', { companyMonthlyTokens: null, companyMonthlyAudMicros: 1800, expectedRevision: null });
    const ok = await ask(draft);
    assert.equal(ok.status, 200); assert.deepEqual(ok.body.data, { kind: 'draft', text: 'a [redacted] reply' });
    assert.deepEqual(sent.map(s => s.key), ['Bearer titan-managed-key']);
    assert.equal(sent[0].text, 'draft a [redacted] reply');
    assert.ok(sent[0].max <= 400, 'the Assistant draft row caps the reply');
    assert.deepEqual(await receipts(A), [{ outcome: 'success', micros: '14' }]);

    // 3. The owner's cap is shared by every request: an outage keeps its worst-case reservation, and the next
    //    request no longer fits the A$ cap, so it is refused before transport.
    mode = 'outage';
    assert.equal((await ask(draft)).status, 503);
    assert.equal(sent.length, 2);
    const held = (await receipts(A)).find(r => r.outcome === 'unavailable');
    assert.ok(held && Number(held.micros) > 500, 'unknown usage keeps the worst-case reservation');
    mode = 'success';
    assert.deepEqual((await ask(draft)).body.data, { kind: 'limit' }, 'an exhausted monthly cap shows the limit message');
    assert.equal(sent.length, 2, 'an exhausted monthly cap never reaches transport');
    // Raising the cap with the current revision lets work resume.
    await budgets.set(A, 'owner-a', { companyMonthlyTokens: null, companyMonthlyAudMicros: 10000, expectedRevision: 1 });
    assert.equal((await ask(draft)).status, 200);
    assert.equal(sent.length, 3);

    // 4. BYOK: no key in the vault means no call; a key that is stored but disabled means no call; an enabled key
    //    is used, never Titan's managed key or the global key.
    await setPlan('sub-a', 'byok');
    assert.equal((await ask(draft)).status, 503);
    assert.equal(sent.length, 3);
    // Saved through the real connector vault and settings store, as the owner's key provisioning would.
    const stores = createPostgresConnectorStores({ pool });
    await new CredentialVault(createSecretBox({ env: SECRET_ENV }), stores.credentials).save(A, COMMERCIAL_OPENAI_CONNECTOR, { type: 'api_key', apiKey: 'company-a-own-key' });
    await db.query('INSERT INTO connector_company_settings(company_id,connector_id,enabled) VALUES($1,$2,false)', [A, COMMERCIAL_OPENAI_CONNECTOR]);
    assert.equal((await ask(draft)).status, 503);
    assert.equal(sent.length, 3);
    await db.query('UPDATE connector_company_settings SET enabled=true WHERE company_id=$1 AND connector_id=$2', [A, COMMERCIAL_OPENAI_CONNECTOR]);
    assert.equal((await ask(draft)).status, 200);
    assert.deepEqual(sent.map(s => s.key).slice(3), ['Bearer company-a-own-key']);
    // BYOK spend still counts against the owner's own monthly cap in the same ledger.
    assert.equal((await receipts(A)).filter(r => r.outcome === 'success').length, 3);

    // 5. One plan covers the app and Front Desk (owner decision, 23 December 2026): a plan bought
    // through the plugin (BYOK) answers in the app with the company's own key, from the same budget.
    await setPlan('sub-a', 'pluginbyok');
    assert.equal((await ask(draft)).status, 200);
    assert.deepEqual(sent.map(s => s.key).slice(4), ['Bearer company-a-own-key']);
    // A plugin-origin managed plan is never sold and never admits AI on any surface.
    await setPlan('sub-a', 'plugin');
    assert.equal((await ask(draft)).status, 503);
    assert.equal(sent.length, 5);

    // 6. A second company with a managed grant but no budget of its own gets nothing from A's budget.
    await subscribe('sub-b', 'owner-b', 'managed', B);
    assert.equal((await ask(draft, 'b')).status, 503);
    assert.equal(sent.length, 5);
    assert.deepEqual(await receipts(B), []);
    assert.equal((await ask('customer count')).status, 200);

    // 7. Actual signed plugin requests use the same runtime and PG ledger, not a separate provider.
    const site='synthetic-a', site2='synthetic-a2', foreign='synthetic-b', secret='a'.repeat(64), secret2='b'.repeat(64), foreignSecret='c'.repeat(64);
    const c1=randomUUID(), c2=randomUUID(), cb=randomUUID();
    for(const [id,co,name,key] of [[c1,A,site,secret],[c2,A,site2,secret2],[cb,B,foreign,foreignSecret]]) {
      await db.query("INSERT INTO tzfd_site_connections(id,company_id,site_id,secret_ciphertext,status,paired_at) VALUES($1,$2,$3,$4,'active',now())",[id,co,name,key]);
    }
    const grantSite=async (co,id,owner,allowed)=>grants.set(co,id,owner,{assistant:allowed,team:false,revision:(await grants.get(co,id,owner)).revision});
    const siteAsk=async (name=site,key=secret,requestId=randomUUID())=>{
      const body=JSON.stringify({contract:AI_CONTRACT,site:name,feature:'assistant.turn',consent:{version:CONSENT_VERSION,scopes:['faq.read','customer.read']},payload:{operation:'draft',request_id:requestId,text:draft}});
      const ts=String(Math.floor(Date.now()/1000)), nonce=randomBytes(16).toString('hex');
      const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/tzfd/v1/ai',{method:'POST',headers:{'content-type':'application/json','X-TZFD-Contract':AI_CONTRACT,'X-TZFD-Site':name,'X-TZFD-Timestamp':ts,'X-TZFD-Nonce':nonce,'X-TZFD-Signature':sign(key,ts,nonce,body)},body});
      const raw=await res.text();
      if(res.status===200)assert.equal(res.headers.get('X-TZFD-Signature'),sign(key,res.headers.get('X-TZFD-Timestamp'),nonce,raw));
      return {status:res.status,body:JSON.parse(raw)};
    };
    await setPlan('sub-a','managed');
    assert.equal((await siteAsk()).body.data.reason,'permission_denied');
    assert.equal(sent.length,5);
    assert.ok(await grantSite(A,c1,'owner-a',true));
    const managedSite=await siteAsk();
    assert.equal(managedSite.body.status,'ok',JSON.stringify(managedSite));
    assert.equal(sent.at(-1).key,'Bearer titan-managed-key');
    assert.equal((await siteAsk(site2,secret2)).body.data.reason,'permission_denied');
    assert.equal((await siteAsk(foreign,foreignSecret)).body.data.reason,'permission_denied');
    assert.equal(sent.length,6);
    // Native and plugin spend the identical monthly ledger; one site's uncertain reservation blocks the app.
    const spend=(await receipts(A)).reduce((sum,r)=>sum+Number(r.micros),0);
    const reserved=Number((await db.query('SELECT max_input_tokens+max_output_tokens AS tokens FROM workforce_model_budget WHERE company_id=$1 AND run_id=$2',[A,managedSite.body.data.run_id])).rows[0].tokens);
    assert.ok(reserved>14);
    await budgets.set(A,'owner-a',{companyMonthlyTokens:null,companyMonthlyAudMicros:spend+reserved,expectedRevision:2});
    mode='outage';
    assert.equal((await siteAsk()).body.status,'service_error');
    assert.equal(sent.length,7);
    mode='success';
    assert.deepEqual((await ask(draft)).body.data,{kind:'limit'});
    assert.equal(sent.length,7,'plugin reservation exhausts the native shared monthly cap');
    const refused=await siteAsk();
    assert.equal(refused.body.status,'allowance_exhausted',JSON.stringify(refused));
    assert.equal(refused.body.data.reason,'budget_exhausted');
    assert.equal(sent.length,7);
    const revision=3;
    await budgets.set(A,'owner-a',{companyMonthlyTokens:null,companyMonthlyAudMicros:100000000,expectedRevision:revision});
    // Seed a synthetic earlier settlement in the current month at the approved managed ceiling.
    // Actual subsequent native and signed plugin reservations both use the same managed subtotal.
    const managedSpend=Number((await db.query("SELECT COALESCE(sum(accounted_micros),0) AS total FROM workforce_model_budget WHERE company_id=$1 AND funding_mode='managed'",[A])).rows[0].total);
    const prior=20_000_000-managedSpend;
    assert.ok(prior>0);
    await db.query(`INSERT INTO workforce_model_budget(company_id,run_id,call_id,attempt,model,budget_day,max_input_tokens,max_output_tokens,input_price_micros,output_price_micros,accounted_tokens,accounted_micros,actual_input_tokens,actual_output_tokens,outcome,settled_at,pool,funding_mode,price_currency,price_revision)
     VALUES($1,'synthetic-prior-managed',gen_random_uuid(),1,'approved',(now() AT TIME ZONE 'UTC')::date,1,1,$2,$2,1,$3,1,0,'success',now(),'team','managed','AUD','synthetic-prior-price')`,[A,prior*1_000_000,prior]);
    assert.deepEqual((await ask(draft)).body.data,{kind:'limit'});
    assert.equal((await siteAsk()).body.status,'allowance_exhausted');
    assert.equal(sent.length,7,'internal managed ceiling is shared across app and plugin, even with a larger owner cap');
    await setPlan('sub-a','byok');
    assert.equal((await siteAsk()).body.status,'ok');
    assert.equal(sent.at(-1).key,'Bearer company-a-own-key');
    await setPlan('sub-a','pluginbyok');
    const requestId=randomUUID();
    assert.equal((await siteAsk(site,secret,requestId)).body.status,'ok');
    assert.equal((await siteAsk(site,secret,requestId)).body.status,'service_error');
    assert.equal(sent.length,9,'duplicate logical request never dispatches again');
    await setPlan('sub-a','plugin');
    assert.equal((await siteAsk()).body.data.reason,'plan_required');
    await setPlan('sub-a','managed');
    assert.ok(await grantSite(A,c1,'owner-a',false));
    assert.equal((await siteAsk()).body.data.reason,'permission_denied');
    assert.ok(await grantSite(A,c1,'owner-a',true));
    await db.query("UPDATE tzfd_site_connections SET paired_at=paired_at+interval '1 second' WHERE id=$1",[c1]);
    assert.equal((await siteAsk()).body.data.reason,'permission_denied');
    await db.query("UPDATE user_subscriptions SET current_period_end=(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 day' WHERE id='sub-a'");
    assert.equal((await siteAsk()).body.data.reason,'plan_required');
    assert.deepEqual((await ask(draft)).body.data,{kind:'unsupported'});
    assert.equal(sent.length,9);
  } finally {
    setActiveWorkforceRuntime(null);
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await pool.end(); await db.end(); await scratch.drop();
  }
});
