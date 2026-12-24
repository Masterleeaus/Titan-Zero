// Actual restricted PostgreSQL and mounted signed status route (#1014). Disposable only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createPostgresFrontDeskStore} from '../../server/infrastructure/front-desk/store-pg.ts';
import {createPaidSiteGrantStore} from '../../server/infrastructure/front-desk/paid-grant-store.ts';
import {createSiteActivationSnapshotReader,createSiteActivationStatusService,SITE_ACTIVATION_CONTRACT,TZFD_SITE_ACTIVATION_PATH} from '../../server/infrastructure/front-desk/site-activation-status.ts';
import {registerSiteActivationStatusRoute} from '../../server/routes/core/front-desk-site-activation-routes.ts';
import {sign} from '../../server/infrastructure/front-desk/contract.ts';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const C='33333333-3333-4333-8333-333333333333', D='44444444-4444-4444-8444-444444444444', E='55555555-5555-4555-8555-555555555555';
const siteA='site-a',siteB='site-b',siteForeign='site-foreign';
const keyA='a'.repeat(64),keyB='b'.repeat(64),keyForeign='c'.repeat(64),keyReplacement='d'.repeat(64);
const connector='workforce-openai',sealedFixture='synthetic-unreadable-do-not-decrypt';
const managedEnv={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'synthetic',WORKFORCE_MODEL_PRICE_CURRENCY:'AUD',WORKFORCE_MODEL_PRICE_REVISION:'synthetic-price',
 WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_MAX_RUN_TOKENS:'5000',WORKFORCE_MODEL_MAX_RUN_MICROS:'5000',
 WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([{domain:'front_desk',action:'draft',field:'response',maxInputTokens:2000,maxOutputTokens:256,maxTotalTokens:2256}]),
 WORKFORCE_MODEL_DOMAIN_POLICY_REVISION:'synthetic-domain',WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS:'20000000',WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS:'50000000',WORKFORCE_MANAGED_OPENAI_API_KEY:'synthetic-dedicated-key'};
const free={plan_level:'free',assistant_granted:false,team_granted:false,budget_configured:false,funding_mode:null,credential_configured:false};
const meta=(tier,origin='plugin',funding='byok')=>({titan_zero_commercial:{catalogue_version:'2026-12-19',tier,funding,origin,currency:'AUD'}});

test('real restricted signed site activation read: same-company grants, tier lapse, repair, nonce and no credential access for Free', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(),pool=new pg.Pool({connectionString:scratch.url,max:3});
 let http;
 try{
  await ensureRestrictedRole(pool);
  await pool.query(`CREATE TABLE companies(id uuid PRIMARY KEY,name text);
    CREATE TABLE users(id text PRIMARY KEY,name text,is_active boolean,is_deleted boolean);
    CREATE TABLE user_company_memberships(company_id uuid,user_id text,role text);
    CREATE TABLE audit_logs(id uuid DEFAULT gen_random_uuid(),user_id text,action text,resource_type text,resource_id text,metadata jsonb,severity text);
    CREATE TABLE plans(id text PRIMARY KEY,name text,features jsonb,is_active boolean,monthly_price numeric,yearly_price numeric);
    CREATE TABLE user_subscriptions(id text PRIMARY KEY,user_id text,company_id uuid,plan_id text,status text,current_period_start timestamp,current_period_end timestamp);
    GRANT USAGE ON SCHEMA public TO desk_app;`);
  await pool.query("INSERT INTO companies VALUES($1,'Synthetic A'),($2,'Synthetic B')",[A,B]);
  await pool.query("INSERT INTO users VALUES('owner-a','A',true,false),('owner-b','B',true,false)");
  await pool.query("INSERT INTO user_company_memberships VALUES($1,'owner-a','owner'),($2,'owner-b','owner')",[A,B]);
  for(const migration of ['0030_tzfd_site_connections','0034_connectors','0044a_audit_company_scope','0050_business_api_authority','0073_tzfd_paid_site_grants','0077_company_ai_monthly_budget'])await pool.query(readMigration(migration));
  await pool.query(`INSERT INTO tzfd_site_connections(id,company_id,site_id,secret_ciphertext,status,paired_at) VALUES
   ($1,$2,$3,$4,'active','2026-01-01T00:00:00Z'),($5,$2,$6,$7,'active','2026-01-01T00:00:00Z'),($8,$9,$10,$11,'active','2026-01-01T00:00:00Z')`,[C,A,siteA,keyA,D,siteB,keyB,E,B,siteForeign,keyForeign]);
  await pool.query("INSERT INTO plans VALUES('paid','Agent Team',$1,true,199,0)",[meta('agent_team')]);
  await pool.query("INSERT INTO user_subscriptions VALUES('sub','owner-a',$1,'paid','active',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day')",[A]);
  const inTenant=(company,fn)=>withTenant(pool,company,fn,{appRole:'desk_app'});
  const grants=createPaidSiteGrantStore(inTenant),g=await grants.get(A,C,'owner-a');
  await grants.set(A,C,'owner-a',{assistant:true,team:true,revision:g.revision});
  // Real canonical owner budget and config rows, synthetic sealed marker deliberately NOT decryptable.
  await inTenant(A,db=>db.query('SELECT * FROM public.set_company_ai_monthly_budget($1::uuid,$2,$3::bigint,$4::bigint,$5::integer)',[A,'owner-a',1000,1000000,null]));
  await inTenant(A,async db=>{await db.query('INSERT INTO connector_company_settings(company_id,connector_id,enabled,config) VALUES($1,$2,true,$3)',[A,connector,{revision:1}]);await db.query('INSERT INTO connector_credentials(company_id,connector_id,sealed,key_version) VALUES($1,$2,$3,$4)',[A,connector,sealedFixture,'not-a-key']);});
  // Assert *actual* transaction role at every relevant SQL read and record exact query shape.
  const statements=[];
  const restrictedPool={async connect(){const client=await pool.connect();return {release:e=>client.release(e),async query(sql,values){
   if(/company_ai_commercial_grants|tzfd_site_connections|company_ai_monthly_budgets|connector_company_settings/.test(sql)){
    assert.equal((await client.query('SELECT current_user')).rows[0].current_user,'desk_app');statements.push(sql);assert.doesNotMatch(sql,/SELECT\s+sealed|key_version/i);
   }return client.query(sql,values);
  }};}};
  const store=createPostgresFrontDeskStore({pool,inTenant}),read=createSiteActivationSnapshotReader(restrictedPool,managedEnv);
  const service=createSiteActivationStatusService({store,crypto:{decrypt:x=>x},readSnapshot:read}); // synthetic site signature secret only; never decrypt provider credential
  const app=express();registerSiteActivationStatusRoute(app,{enabled:false,rateLimiter:(_q,_r,next)=>next(),service});
  http=app.listen(0,'127.0.0.1');await new Promise(r=>http.once('listening',r));const base='http://127.0.0.1:'+http.address().port;
  const headers=(site,key,nonce=randomBytes(16).toString('hex'))=>{const ts=String(Math.floor(Date.now()/1000));return {'X-TZFD-Contract':SITE_ACTIVATION_CONTRACT,'X-TZFD-Site':site,'X-TZFD-Timestamp':ts,'X-TZFD-Nonce':nonce,'X-TZFD-Signature':sign(key,ts,nonce,'')};};
  const call=async(site,key,h=headers(site,key))=>{const response=await fetch(base+TZFD_SITE_ACTIVATION_PATH,{headers:h});const body=await response.text();assert.ok(!body.includes(sealedFixture));assert.ok(!body.includes('synthetic-dedicated-key'));if(response.ok){assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('x-tzfd-signature'),sign(key,response.headers.get('x-tzfd-timestamp'),h['X-TZFD-Nonce'],body));}return {status:response.status,body:response.ok?JSON.parse(body):null};};
  assert.equal((await call(siteA,keyA)).status,404,'disabled route absent');
  registerSiteActivationStatusRoute(app,{enabled:true,rateLimiter:(_q,_r,next)=>next(),service});
  const view=(site,flags)=>({contract:SITE_ACTIVATION_CONTRACT,site,...flags});
  const team={plan_level:'agent_team',assistant_granted:true,team_granted:true,budget_configured:true,funding_mode:'byok',credential_configured:true};
  assert.deepEqual(await call(siteA,keyA),{status:200,body:view(siteA,team)});
  statements.length=0;assert.deepEqual((await call(siteB,keyB)).body,view(siteB,{...free,plan_level:'agent_team'}));assert.ok(!statements.some(q=>/monthly_budgets|connector_credentials/.test(q)));
  assert.deepEqual((await call(siteForeign,keyForeign)).body,view(siteForeign,free));assert.equal((await call(siteB,keyA)).status,401);
  const replay=headers(siteA,keyA);assert.equal((await call(siteA,keyA,replay)).status,200);assert.equal((await call(siteA,keyA,replay)).status,409);
  await pool.query("UPDATE plans SET features=$1 WHERE id='paid'",[meta('assistant')]);assert.deepEqual((await call(siteA,keyA)).body,view(siteA,{...team,plan_level:'assistant',team_granted:false}));
  // Funding changes are live canonical reads, not an inferred tier or local cache.
  await pool.query("UPDATE plans SET features=$1 WHERE id='paid'",[meta('assistant','native','managed')]);
  statements.length=0;assert.deepEqual((await call(siteA,keyA)).body,view(siteA,{...team,plan_level:'assistant',team_granted:false,funding_mode:'managed'}));
  assert.ok(!statements.some(q=>/connector_credentials|connector_company_settings/.test(q)));
  managedEnv.WORKFORCE_MANAGED_OPENAI_API_KEY=undefined;
  assert.deepEqual((await call(siteA,keyA)).body,view(siteA,{...team,plan_level:'assistant',team_granted:false,funding_mode:'managed',credential_configured:false}));
  await pool.query("UPDATE plans SET features=$1 WHERE id='paid'",[meta('assistant','plugin','managed')]);
  statements.length=0;assert.deepEqual((await call(siteA,keyA)).body,view(siteA,free));
  assert.ok(!statements.some(q=>/monthly_budgets|connector_credentials/.test(q)));
  await pool.query("UPDATE plans SET features=$1 WHERE id='paid'",[meta('assistant','native','byok')]);
  assert.deepEqual((await call(siteA,keyA)).body,view(siteA,{...team,plan_level:'assistant',team_granted:false}));
  // Actual plan lapse bypasses all budget/key configuration queries, even when permissions are removed.
  await pool.query("UPDATE user_subscriptions SET current_period_end=(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 day'");
  await pool.query('REVOKE SELECT ON company_ai_monthly_budgets,connector_credentials,connector_company_settings FROM desk_app');statements.length=0;
  assert.deepEqual((await call(siteA,keyA)).body,view(siteA,free));assert.ok(!statements.some(q=>/monthly_budgets|connector_credentials/.test(q)));
  await pool.query('GRANT SELECT ON company_ai_monthly_budgets,connector_credentials,connector_company_settings TO desk_app');
  await pool.query("UPDATE user_subscriptions SET current_period_end=clock_timestamp()+interval '1 day'");
  const current=await grants.get(A,C,'owner-a');await grants.set(A,C,'owner-a',{assistant:false,team:false,revision:current.revision});
  assert.deepEqual((await call(siteA,keyA)).body,view(siteA,{...free,plan_level:'assistant'}));
  const revoked=await grants.get(A,C,'owner-a');await grants.set(A,C,'owner-a',{assistant:true,team:true,revision:revoked.revision});
  // Pairing revision and secret replacement invalidate old grant and old signed request.
  await pool.query("UPDATE tzfd_site_connections SET paired_at=paired_at+interval '1 microsecond',secret_ciphertext=$2 WHERE id=$1",[C,keyReplacement]);
  assert.equal((await call(siteA,keyA)).status,401);assert.deepEqual((await call(siteA,keyReplacement)).body,view(siteA,{...free,plan_level:'assistant'}));
  await store.revokeConnection(A,C);assert.equal((await call(siteA,keyReplacement)).status,401);
 }finally{if(http){http.closeAllConnections();await new Promise(r=>http.close(r));}await pool.end();await scratch.drop();}
});
