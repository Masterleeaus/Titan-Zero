import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createTenantModelProvider } from '../../server/workforce/runtime/tenant-model-provider.ts';
import { inspectModelCallReceipt } from '../../server/workforce/runtime/model-usage-receipt.mjs';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C='cccccccc-cccc-4ccc-8ccc-cccccccccccc', D='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const env={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'approved',WORKFORCE_OPENAI_API_KEY:'synthetic-key'};
const policy={model:'approved',inputMicrosPerMillion:1000000,outputMicrosPerMillion:1000000,maxRunTokens:500,maxRunMicros:500,caps:{assistant:{period:'month',maxTokens:500,maxMicros:500},team:{period:'month',maxTokens:500,maxMicros:500}}};
const request={companyId:A,runId:'run-1',callId:C,system:'private secret',prompt:'synthetic question',maxOutputTokens:20};

test('tenant provider reserves before dispatch, settles before delivery and refuses unauthorized or duplicate calls', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase();
 const admin=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await admin.connect();
  await ensureRestrictedRole(admin);
  await admin.query('CREATE TABLE public.companies(id uuid PRIMARY KEY)');
  await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await admin.query('INSERT INTO public.companies(id) VALUES($1),($2)',[A,B]);
  await admin.query(readMigration('0057_workforce_model_budget'));
  await admin.query(readMigration('0076_workforce_model_budget_pool'));
  const receipt=(co,call)=>withTenant(pool,co,db=>inspectModelCallReceipt(db,co,'run-1',call),{appRole:'desk_app'});
  let calls=0,allow=true,revokeOnSend=false;
  const deps={pool,companyId:A,policy,allowance:'assistant',authorize:async(co,run,call)=>{
   assert.equal(co,A);assert.equal(run,'run-1');assert.ok([C,D].includes(call));
   return allow;
  },redact:(co,value)=>{assert.equal(co,A);return value.replaceAll('secret','[redacted]');},
   async fetch(url,options){
    calls++;
    assert.equal(url,'https://api.openai.com/v1/chat/completions');
    const body=JSON.parse(options.body);
    assert.equal(body.messages[0].content,'private [redacted]');
    const pending=await admin.query('SELECT outcome,accounted_tokens::text AS tokens FROM public.workforce_model_budget WHERE company_id=$1 AND outcome IS NULL',[A]);
    assert.equal(pending.rows.length,1);
    assert.ok(Number(pending.rows[0].tokens)>20);
    const reserved=await receipt(A,revokeOnSend?D:C);
    assert.equal(reserved.reservationCount,1);
    assert.equal(reserved.settledCount,0);
    assert.equal(reserved.allRecordedUsage,null);
    assert.equal(reserved.providerCalls,null);
    if(revokeOnSend)allow=false;
    return Response.json({usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},choices:[{finish_reason:'stop',message:{content:'answer secret'}}]});
   }};
  assert.equal(createTenantModelProvider({...env,WORKFORCE_MODEL_ENABLED:'false'},deps),null);
  assert.equal(createTenantModelProvider({...env,WORKFORCE_OPENAI_MODEL:'unapproved'},deps),null);
  // An allowance with no configured cap never builds a provider.
  assert.equal(createTenantModelProvider(env,{...deps,allowance:'smart_task'}),null);
  const provider=createTenantModelProvider(env,deps);
  assert.ok(provider);
  assert.deepEqual(await provider.complete({...request,companyId:B}),{ok:false,reason:'invalid_input'});
  allow=false;
  assert.deepEqual(await provider.complete(request),{ok:false,reason:'invalid_input'});
  assert.equal(calls,0);
  allow=true;
  assert.deepEqual(await provider.complete(request),{ok:true,text:'answer [redacted]',usage:{inputTokens:10,outputTokens:4,totalTokens:14}});
  const settled=await admin.query('SELECT outcome,accounted_micros::text AS micros FROM public.workforce_model_budget WHERE company_id=$1 AND call_id=$2',[A,C]);
  assert.deepEqual(settled.rows,[{outcome:'success',micros:'14'}]);
  const read=await receipt(A,C);
  assert.deepEqual(read.allRecordedUsage,{inputTokens:'10',outputTokens:'4',totalTokens:'14',pricedMicros:'14'});
  assert.equal(read.providerCalls,null);
  assert.equal(read.billedMicros,null);
  assert.equal(await receipt(B,C),null);
  await assert.rejects(withTenant(pool,B,db=>inspectModelCallReceipt(db,A,'run-1',C),{appRole:'desk_app'}),/tenant scope mismatch/);
  assert.deepEqual(await provider.complete(request),{ok:false,reason:'budget_exhausted'});
  const limited=createTenantModelProvider(env,{...deps,policy:{...policy,maxRunMicros:15}});
  assert.deepEqual(await limited.complete({...request,callId:D}),{ok:false,reason:'budget_exhausted'});
  assert.equal(calls,1);
  assert.equal(await receipt(A,D),null);
  revokeOnSend=true;
  assert.deepEqual(await provider.complete({...request,callId:D}),{ok:false,reason:'unavailable'});
  assert.equal(calls,2);
  assert.equal((await receipt(A,D)).allRecordedUsage.pricedMicros,'14');
  const final=await admin.query('SELECT company_id,outcome,accounted_tokens::text AS tokens FROM public.workforce_model_budget ORDER BY call_id');
  assert.deepEqual(final.rows,[{company_id:A,outcome:'success',tokens:'14'},{company_id:A,outcome:'success',tokens:'14'}]);
 }finally{await pool.end();await admin.end();await scratch.drop();}
});

test('mounted Assistant uses real persisted runs, native paid entitlement and tenant-priced receipts; denial and outage fail closed',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 let server;
 const {default:express}=await import('express');
 const {composeWorkforceRuntime,setActiveWorkforceRuntime,resetCompanySweepsForTests}=await import('../../server/workforce/runtime/compose.ts');
 const {createPgRunStore}=await import('../../server/workforce/runtime/pg-store.ts');
 const {buildModelDraft}=await import('../../server/workforce/runtime/model-draft-config.ts');
 const {createPaidPlanEntitlement}=await import('../../server/workforce/runtime/paid-plan-entitlement.ts');
 const {customerAccess,CUSTOMER_MEMBERSHIP_SQL}=await import('../../server/routes/core/customer-access.ts');
 const {registerAssistantReadRoutes}=await import('../../server/routes/core/assistant-read-routes.ts');
 const {customerCountDefinition,readCustomerCount}=await import('../../server/intelligence/assistant-customer-read.ts');
 const {createControlState}=await import('../../server/workforce/runtime/controls.ts');
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);CREATE TABLE audit_logs(id varchar PRIMARY KEY,company_id uuid,user_id varchar,action text,resource_type text,resource_id varchar,metadata jsonb,severity text);");
  await db.query(readMigration('0017_user_company_memberships'));
  await db.query(readMigration('0041_company_invitations'));
  await db.query(readMigration('0044_clients_properties'));
  await db.query(readMigration('0050_business_api_authority'));
  // Use the registered migration's exact workforce section, not a parallel test-only run schema.
  const parity=readMigration('0055_fresh_install_schema_parity');
  const start=parity.indexOf('CREATE TABLE IF NOT EXISTS public.workforce_runs (');
  const end=parity.indexOf('-- 3. Conversation store columns',start);
  assert.ok(start>=0&&end>start);await db.query(parity.slice(start,end));
  await db.query(readMigration('0057_workforce_model_budget'));
  await db.query(readMigration('0076_workforce_model_budget_pool'));
  await db.query("CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL DEFAULT true);CREATE TABLE user_subscriptions(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar NOT NULL,plan_id varchar NOT NULL,status text NOT NULL,current_period_end timestamp NOT NULL,company_id uuid);");
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner-a'),('owner-b')");
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('owner-a',$1,'owner'),('owner-b',$2,'owner')",[A,B]);
  await db.query("INSERT INTO plans VALUES('paid','paid',49,490,true),('free','free',0,0,true)");
  await db.query("INSERT INTO user_subscriptions(user_id,plan_id,status,current_period_end,company_id) VALUES('owner-a','paid','active',now()+interval '1 day',$1),('owner-b','free','active',now()+interval '1 day',$2)",[A,B]);
  await db.query("INSERT INTO clients(company_id,name) VALUES($1,'private A'),($2,'private B')",[A,B]);
  const env={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'approved',WORKFORCE_OPENAI_API_KEY:'synthetic-key',
   WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',
   WORKFORCE_MODEL_MAX_RUN_TOKENS:'1000',WORKFORCE_MODEL_MAX_RUN_MICROS:'1000',
   WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS:'1000',WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS:'1000',WORKFORCE_MODEL_TEAMS_MONTH_TOKENS:'1000',WORKFORCE_MODEL_TEAMS_MONTH_MICROS:'1000'};
  const entitlement=createPaidPlanEntitlement({db:pool});
  let calls=0,mode='success';
  const built=buildModelDraft(env,{pool,entitlement,
   authorizeActor:async(co,actor)=>{const rows=(await pool.query(CUSTOMER_MEMBERSHIP_SQL,[actor,co])).rows;return rows.length===1&&['owner','admin','member'].includes(rows[0].role);},
   redact:(_co,text)=>text.replaceAll('secret','[redacted]'),
   async fetch(url,options){
    calls++;assert.equal(url,'https://api.openai.com/v1/chat/completions');
    const body=JSON.parse(options.body);assert.equal(body.store,false);assert.equal(body.messages[1].content,'draft a [redacted] reply');
    const pending=(await db.query("SELECT company_id,run_id,call_id FROM workforce_model_budget WHERE outcome IS NULL")).rows;
    assert.equal(pending.length,1);assert.equal(pending[0].company_id,A);assert.equal(pending[0].run_id,pending[0].call_id);
    assert.equal((await db.query('SELECT status FROM workforce_runs WHERE id=$1',[pending[0].run_id])).rows[0].status,'running');
    if(mode==='revoke')await db.query("DELETE FROM user_company_memberships WHERE company_id=$1 AND user_id='owner-a'",[A]);
    if(mode==='outage')return new Response(null,{status:503});
    return Response.json({usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},choices:[{finish_reason:'stop',message:{content:'a [redacted] reply'}}]});
   }});
  assert.equal(built.ok,true);
  const store=createPgRunStore(pool);resetCompanySweepsForTests();
  const deps={store,catalogue:new Map(),approvalService:{async gateAction(){throw Error('unexpected approval');},async getApproval(){return null;},async markExecuted(){return null;}},
   readStore:{async listBookings(){return [];},async getBooking(){return null;},async listInvoices(){return [];},async getInvoice(){return null;},async listPayments(){return [];}},
   redact:value=>value,controls:{state:()=>createControlState()}};
  const runtime=composeWorkforceRuntime({...deps,modelDraft:built.draft});setActiveWorkforceRuntime(runtime);
  runtime.registry.register(customerCountDefinition((co,actor)=>withTenant(pool,co,client=>readCustomerCount(client,co,actor),{appRole:'desk_app'})));
  const app=express();app.use(express.json());
  // This isolated route test injects fixture identities at the auth boundary; native membership, provider,
  // run persistence and ledger are real. Full JWT verification is separately covered by business HTTP acceptance.
  registerAssistantReadRoutes(app,{registry:runtime.registry,authenticate(req,res,next){
   const token=req.headers.authorization;
   if(!['a','b','foreign'].includes(token))return res.sendStatus(401);
   req.userId=token==='b'?'owner-b':'owner-a';req.user={id:req.userId,companyId:token==='a'?A:B};next();
  },requireMember:customerAccess(pool)});
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const ask=(text,token='a')=>fetch('http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read',{method:'POST',headers:{authorization:token,'content-type':'application/json'},body:JSON.stringify({text})});
  assert.equal((await ask('customer count')).status,200);assert.equal(calls,0);
  assert.equal((await ask('draft a secret reply','foreign')).status,403);
  for (let i=0;i<3;i++) assert.deepEqual((await (await ask('draft a secret reply','b')).json()).data,{kind:'unsupported'});
  assert.equal(calls,0);
  assert.deepEqual(await store.listRuns(B),[]);
  assert.deepEqual(await store.listAudit(B),[]);
  const ok=await ask('draft a secret reply');assert.equal(ok.status,200);assert.deepEqual((await ok.json()).data,{kind:'draft',text:'a [redacted] reply'});
  const success=(await store.listRuns(A)).find(r=>r.status==='completed');assert.ok(success);assert.equal(success.budget.tokensUsed,14);
  assert.equal((await store.listAudit(A,success.id)).find(e=>e.kind==='run.created').data.modelRequestedBy,'owner-a');
  const receipt=await withTenant(pool,A,client=>inspectModelCallReceipt(client,A,success.id,success.id),{appRole:'desk_app'});
  assert.deepEqual(receipt.allRecordedUsage,{inputTokens:'10',outputTokens:'4',totalTokens:'14',pricedMicros:'14'});
  assert.equal(await withTenant(pool,B,client=>inspectModelCallReceipt(client,B,success.id,success.id),{appRole:'desk_app'}),null);
  // Restart composition against the same persisted run store and budget ledger.
  setActiveWorkforceRuntime(composeWorkforceRuntime({...deps,modelDraft:built.draft}));
  mode='revoke';assert.equal((await ask('draft a secret reply')).status,503);assert.equal(calls,2);
  assert.equal((await ask('draft a secret reply')).status,403);assert.equal(calls,2);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('owner-a',$1,'owner')",[A]);
  mode='outage';assert.equal((await ask('draft a secret reply')).status,503);assert.equal(calls,3);
  mode='success';assert.deepEqual((await (await ask('draft a secret reply')).json()).data,{kind:'limit'});assert.equal(calls,3);
  setActiveWorkforceRuntime(null);assert.equal((await ask('draft a secret reply')).status,503);assert.equal(calls,3);
  assert.equal((await ask('customer count')).status,200);
  const final=(await db.query('SELECT outcome,actual_input_tokens,accounted_tokens::text AS tokens FROM workforce_model_budget WHERE company_id=$1 ORDER BY settled_at',[A])).rows;
  assert.equal(final.length,3);assert.equal(final.filter(r=>r.outcome==='success'&&r.tokens==='14').length,2);
  const outage=final.find(r=>r.outcome==='unavailable');assert.ok(outage);assert.equal(outage.actual_input_tokens,null);assert.ok(Number(outage.tokens)>256);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM workforce_model_budget WHERE company_id=$1',[B])).rows[0].n,0);
 }finally{
  setActiveWorkforceRuntime(null);
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  await pool.end();await db.end();await scratch.drop();
 }
});

test('signed Front Desk Assistant uses shared persisted run and priced ledger; duplicate, revoked and Team requests fail closed',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:5});
 const {randomBytes,randomUUID}=await import('node:crypto');
 const {composeWorkforceRuntime,setActiveWorkforceRuntime,resetCompanySweepsForTests}=await import('../../server/workforce/runtime/compose.ts');
 const {createPgRunStore}=await import('../../server/workforce/runtime/pg-store.ts');
 const {buildModelDraft}=await import('../../server/workforce/runtime/model-draft-config.ts');
 const {createFrontDeskService}=await import('../../server/infrastructure/front-desk/service.ts');
 const {createPostgresFrontDeskStore,createPostgresFrontDeskPlanStore}=await import('../../server/infrastructure/front-desk/store-pg.ts');
 const {dispatchPaidFrontDesk}=await import('../../server/infrastructure/front-desk/paid-dispatch.ts');
 const {AI_CONTRACT,PAIRING_CONTRACT,CONSENT_VERSION,sign}=await import('../../server/infrastructure/front-desk/contract.ts');
 const {siteModelRunId}=await import('../../server/workforce/runtime/site-model-identity.ts');
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query('CREATE TABLE public.companies(id uuid PRIMARY KEY); GRANT USAGE ON SCHEMA public TO desk_app;');
  await db.query('INSERT INTO companies VALUES($1),($2)',[A,B]);
  const parity=readMigration('0055_fresh_install_schema_parity');
  const start=parity.indexOf('CREATE TABLE IF NOT EXISTS public.workforce_runs (');
  const end=parity.indexOf('-- 3. Conversation store columns',start);
  assert.ok(start>=0&&end>start);await db.query(parity.slice(start,end));
  await db.query(readMigration('0057_workforce_model_budget'));
  await db.query(readMigration('0076_workforce_model_budget_pool'));
  await db.query(readMigration('0030_tzfd_site_connections'));
  await db.query(readMigration('0038_tzfd_company_plans'));
  const inTenant=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const connections=createPostgresFrontDeskStore({pool,inTenant});
  const plans=createPostgresFrontDeskPlanStore({pool});
  await plans.setPlanLevel(A,'agent_team','platform-admin');
  let calls=0,grant=true,revokeDuringCall=false,paid=true;
  const entitlement={hasPaidPlan:async co=>co===A&&paid};
  const built=buildModelDraft({
   WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'approved',WORKFORCE_OPENAI_API_KEY:'synthetic-key',
   WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',
   WORKFORCE_MODEL_MAX_RUN_TOKENS:'1500',WORKFORCE_MODEL_MAX_RUN_MICROS:'1500',
   WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS:'10000',WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_TOKENS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_MICROS:'10000'
  },{pool,entitlement,authorizeActor:async()=>{throw Error('site must not impersonate human');},
   redact:(_co,text)=>text.replaceAll('secret','[redacted]'),
   async fetch(url,options){
    calls++;assert.equal(url,'https://api.openai.com/v1/chat/completions');
    const body=JSON.parse(options.body);assert.equal(body.store,false);
    assert.match(body.messages[0].content,/reactive Front Desk business assistant/);
    assert.equal(body.messages[1].content,'Draft a [redacted] note');
    const pending=(await db.query('SELECT company_id,run_id,call_id FROM workforce_model_budget WHERE outcome IS NULL')).rows;
    assert.equal(pending.length,1);assert.equal(pending[0].company_id,A);assert.equal(pending[0].run_id,pending[0].call_id);
    if(revokeDuringCall)grant=false;
    return Response.json({usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},choices:[{finish_reason:'stop',message:{content:'Prepared note'}}]});
   }});
  assert.equal(built.ok,true);const store=createPgRunStore(pool);
  const deps={store,catalogue:new Map(),approvalService:{async gateAction(){throw Error('unexpected approval');},async getApproval(){return null;},async markExecuted(){return null;}},
   readStore:{async listBookings(){return [];},async getBooking(){return null;},async listInvoices(){return [];},async getInvoice(){return null;},async listPayments(){return [];}},
   redact:value=>value,modelDraft:built.draft};
  resetCompanySweepsForTests();setActiveWorkforceRuntime(composeWorkforceRuntime(deps));
  const service=createFrontDeskService({store:connections,plans,crypto:{encrypt:v=>v,decrypt:v=>v},model:null,meter:null,
   featureEndpoint:'https://titanzero.pro/api/tzfd/v1/ai',paidAccess:async c=>await entitlement.hasPaidPlan(c)?{companyId:c,tier:'agent_team',origin:'plugin',funding:'byok',currency:'AUD',catalogueVersion:'2026-12-19',subscriptionId:'sub',planId:'plan'}:null,
   paidGrantRevision:async p=>p.companyId===A&&grant?`${p.pairingRevision}:1767225602.000001`:null,paidDispatch:dispatchPaidFrontDesk});
  const connection=await service.createConnection(A,'owner-a','Test site');
  const site='site-runtime-a';
  const paired=await service.pair(JSON.stringify({contract:PAIRING_CONTRACT,site,nonce:randomBytes(16).toString('hex'),code:connection.pairingCode}),{});
  assert.equal(paired.status,200);
  const requestId=randomUUID(),payload={operation:'draft',request_id:requestId,text:'Draft a secret note'};
  const send=async (value=payload,feature='assistant.turn',scopes=['faq.read','customer.read'])=>{
   const body=JSON.stringify({contract:AI_CONTRACT,site,feature,consent:{version:CONSENT_VERSION,scopes},payload:value});
   const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomBytes(16).toString('hex');
   const reply=await service.handleAi(body,{'x-tzfd-contract':AI_CONTRACT,'x-tzfd-site':site,'x-tzfd-timestamp':timestamp,'x-tzfd-nonce':nonce,'x-tzfd-signature':sign(connection.siteSecret,timestamp,nonce,body)});
   assert.equal(reply.status,200);assert.equal(reply.headers['X-TZFD-Signature'],sign(connection.siteSecret,reply.headers['X-TZFD-Timestamp'],nonce,reply.body));
   return JSON.parse(reply.body);
  };
  grant=false;assert.equal((await send()).status,'service_error');assert.equal(calls,0);
  grant=true;paid=false;assert.equal((await send()).status,'service_error');assert.equal(calls,0);
  paid=true;const results=await Promise.all([send(),send()]);
  const success=results.filter(x=>x.status==='ok');assert.equal(success.length,1);assert.equal(calls,1);
  const runId=siteModelRunId(A,{connectionId:connection.id,requestId,pairingRevision:(await connections.findActiveBySite(site)).pairingRevision});
  assert.deepEqual(success[0].data,{kind:'draft',text:'Prepared note',run_id:runId});
  const created=(await store.listAudit(A,runId)).find(e=>e.kind==='run.created');
  assert.equal(created.data.modelSiteConnectionId,connection.id);assert.equal(created.data.modelSiteRequestId,requestId);
  assert.equal(created.data.modelRequestedBy,undefined);
  assert.equal((await store.getRun(A,runId)).status,'completed');
  assert.equal(await store.getRun(B,runId),null);
  const receipt=await inTenant(A,client=>inspectModelCallReceipt(client,A,runId,runId));
  assert.deepEqual(receipt.allRecordedUsage,{inputTokens:'10',outputTokens:'4',totalTokens:'14',pricedMicros:'14'});
  setActiveWorkforceRuntime(composeWorkforceRuntime(deps));
  assert.equal((await send()).status,'service_error');assert.equal(calls,1);
  assert.equal((await send({operation:'start',request_id:randomUUID(),role:'front-desk-booking-coordinator',text:'Review requests'},'agent.run',['booking.read','booking.write','customer.read'])).status,'service_error');assert.equal(calls,1);
  revokeDuringCall=true;assert.equal((await send({...payload,request_id:randomUUID()})).status,'service_error');assert.equal(calls,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM workforce_model_budget WHERE company_id=$1',[A])).rows[0].n,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM workforce_model_budget WHERE company_id=$1',[B])).rows[0].n,0);
 }finally{setActiveWorkforceRuntime(null);await pool.end();await db.end();await scratch.drop();}
});
