// #1089/#710: actual priced tenant transport and real owner-controlled settings.
// The Assistant/Team request identities are trusted test bindings, not mounted
// workforce routes. Smart Task uses its actual server-side inference entry point.
// Only the outbound provider is synthetic; the database and credential vault are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createTenantModelProvider} from '../../server/workforce/runtime/tenant-model-provider.ts';
import {createCommercialRuntimeConfig,commercialDraftEnvironment,readCommercialDomainRegistry} from '../../server/workforce/runtime/commercial-runtime-config.ts';
import {createCompanyAiBudgetStore} from '../../server/workforce/runtime/company-ai-budget.ts';
import {createCompanyByokKeyStore} from '../../server/workforce/runtime/company-byok-key.ts';
import {readModelPolicy} from '../../server/workforce/runtime/model-policy-env.ts';
import {resolveFieldTokenPolicy} from '../../server/workforce/runtime/domain-token-policy.ts';
import {inferOverdueMinimum} from '../../server/workforce/smart-tasks/overdue-configuration.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const owner=co=>co===A?'owner-a':'owner-b';
const metadata=funding=>({titan_zero_commercial:{catalogue_version:'2026-12-19',tier:'agent_team',funding,origin:'native',currency:'AUD'}});
const scopes={
 assistant:{domain:'assistant',action:'draft',field:'response'},
 team:{domain:'sales',action:'draft',field:'response'},
 smart_task:{domain:'smart_task',action:'setup',field:'overdue_minimum'},
};
// Synthetic fixture ceilings, not new production defaults.
const rows=Object.values(scopes).map(scope=>({...scope,maxInputTokens:1500,maxOutputTokens:48,maxTotalTokens:1548}));
const env={
 CHATBOT_SECRET_KEY:Buffer.alloc(32,13).toString('base64'),
 WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'approved',
 WORKFORCE_MODEL_PRICE_CURRENCY:'AUD',WORKFORCE_MODEL_PRICE_REVISION:'test-aud-r1',
 WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',
 WORKFORCE_MODEL_MAX_RUN_TOKENS:'2048',WORKFORCE_MODEL_MAX_RUN_MICROS:'2048',
 WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS:'50000000',
 WORKFORCE_MANAGED_OPENAI_API_KEY:'synthetic-managed-key',WORKFORCE_OPENAI_API_KEY:'must-not-be-used',
 WORKFORCE_MODEL_DOMAIN_POLICY_REVISION:'test-r1',WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify(rows),
 SMART_TASK_SETUP_ENABLED:'true',
};
const smartPrompt='Please create an internal review task when more than five overdue invoices remain.';

test('commercial Assistant, Team and Smart Task compete for one owner cap across funding changes',{skip:!enabled,timeout:90000},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:8});
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
   CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
   CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL REFERENCES companies(id),role text NOT NULL,PRIMARY KEY(user_id,company_id));
   CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL,features jsonb);
   CREATE TABLE user_subscriptions(id varchar PRIMARY KEY,user_id varchar,company_id uuid,plan_id varchar,status text,current_period_start timestamp,current_period_end timestamp);
   CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());
   GRANT USAGE ON SCHEMA public TO desk_app;`);
  for(const m of ['0034_connectors','0044a_audit_company_scope','0050_business_api_authority','0057_workforce_model_budget','0076_workforce_model_budget_pool','0077_company_ai_monthly_budget'])await db.query(readMigration(m));
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner-a'),('owner-b')");
  await db.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('owner-b',$2,'owner')",[A,B]);
  await db.query("INSERT INTO plans VALUES('managed','Team managed',249,NULL,true,$1),('byok','Team BYOK',199,NULL,true,$2)",[metadata('managed'),metadata('byok')]);
  await db.query("INSERT INTO user_subscriptions VALUES('a','owner-a',$1,'managed','active',now()-interval '1 day',now()+interval '1 day'),('b','owner-b',$2,'managed','active',now()-interval '1 day',now()+interval '1 day')",[A,B]);
  const budgets=createCompanyAiBudgetStore(pool),keys=createCompanyByokKeyStore(pool,env);
  const set=(co,tokens,micros,rev)=>budgets.set(co,owner(co),{companyMonthlyTokens:tokens,companyMonthlyAudMicros:micros,expectedRevision:rev});
  const ledger=async co=>(await db.query('SELECT pool,funding_mode,price_currency,price_revision,outcome,accounted_tokens::int AS tokens,accounted_micros::int AS micros FROM public.workforce_model_budget WHERE company_id=$1 ORDER BY created_at,call_id',[co])).rows;
  const total=(receipts,field)=>receipts.reduce((sum,r)=>sum+r[field],0);
  const config=createCommercialRuntimeConfig(env,pool),approved=readModelPolicy(env,'commercial');
  assert.ok(config);assert.equal(approved.ok,true);
  const sent=[];let mode='outage';
  const transport=(co,lane)=>async(url,options)=>{
   const body=JSON.parse(options.body);
   // Dispatch only after the reservation is visible on an independent connection.
   const pending=(await db.query("SELECT count(*)::int AS n FROM public.workforce_model_budget WHERE company_id=$1 AND pool=$2 AND outcome IS NULL",[co,lane])).rows[0].n;
   sent.push({co,lane,key:options.headers.Authorization,pending,url,store:body.store});
   if(mode==='outage')return new Response(null,{status:503});
   return Response.json({usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},choices:[{finish_reason:'stop',message:{content:lane==='smart_task'?'{"minimumCount":6}':'Bounded reply'}}]});
  };
  const ask=async(co,lane)=>{
   if(lane==='smart_task')return inferOverdueMinimum(pool,co,owner(co),smartPrompt,env,transport(co,lane));
   const callId=randomUUID(),identity={companyId:co,runId:callId,callId};
   const bound=r=>r.companyId===co&&r.runId===callId&&r.callId===callId;
   const provider=createTenantModelProvider(commercialDraftEnvironment(env),{
    pool,companyId:co,policy:approved.policy,allowance:lane,origin:'native',commercial:config.commercial,
    async authorize(companyId,runId,requestId){
     if(!bound({companyId,runId,callId:requestId}))return false;
     return withTenant(pool,co,async d=>(await d.query('SELECT public.business_actor_role($1,$2) AS role',[co,owner(co)])).rows[0]?.role==='owner',{appRole:'desk_app'});
    },
    async resolveTokenPolicy(r){
     const live=readCommercialDomainRegistry(env);
     return bound(r)&&live?resolveFieldTokenPolicy({...identity,...scopes[lane]},live.registry,live.revision,null,new Date()):null;
    },
    redact:(_co,value)=>value,fetch:transport(co,lane),
   });
   assert.ok(provider);
   // Each attempt must reserve >450 and <=900 tokens, so a 900-token
   // remainder can fund any one lane, but no combination of two.
   return provider.complete({...identity,system:'Return a short reply.',prompt:'review '.repeat(50).trim(),maxOutputTokens:48});
  };
  const lanes=['assistant','team','smart_task'];
  const race=co=>Promise.all(lanes.map(lane=>ask(co,lane)));
  const dispatches=(before,co,key,count)=>{
   const batch=sent.slice(before);assert.equal(batch.length,count);
   assert.ok(batch.every(s=>s.co===co&&s.key==='Bearer '+key&&s.pending===1&&s.url==='https://api.openai.com/v1/chat/completions'&&s.store===false));
  };

  // Real owner token cap, three different allowance pools, concurrent request
  // identities. Unknown usage retains its reservation after a provider outage.
  await set(A,900,100000000,null);
  await race(A);dispatches(0,A,'synthetic-managed-key',1);
  let first=await ledger(A);assert.equal(first.length,1);
  assert.equal(first[0].outcome,'unavailable');assert.equal(first[0].funding_mode,'managed');
  assert.ok(first[0].tokens>450&&first[0].tokens<=900);
  assert.equal(first[0].tokens,first[0].micros);
  await race(A);dispatches(1,A,'synthetic-managed-key',0);
  assert.deepEqual(await ledger(A),first);

  // Same company switches funding and enables an actual encrypted own key.
  // This must not reset the aggregate monthly token total.
  await db.query("UPDATE user_subscriptions SET plan_id='byok' WHERE id='a'");
  assert.deepEqual(await keys.change(A,owner(A),{action:'store',key:'synthetic-company-a-key',expectedRevision:null}),{stored:true,enabled:false,revision:1});
  assert.deepEqual(await keys.change(A,owner(A),{action:'enable',expectedRevision:1}),{stored:true,enabled:true,revision:2});
  await race(A);dispatches(1,A,'synthetic-company-a-key',0);
  assert.deepEqual(await ledger(A),first);

  // AUD-only owner cap: exactly 900 additional micros, across funding modes.
  // Managed usage must still count even though the current subscription is BYOK.
  const costCap=total(first,'micros')+900;
  await set(A,null,costCap,1);
  await race(A);dispatches(1,A,'synthetic-company-a-key',1);
  let second=await ledger(A);assert.equal(second.length,2);
  const byok=second.find(r=>r.funding_mode==='byok');
  assert.ok(byok&&byok.tokens>450&&byok.tokens<=900&&byok.outcome==='unavailable');
  assert.ok(total(second,'micros')<=costCap);
  assert.ok(second.every(r=>r.price_currency==='AUD'&&r.price_revision==='test-aud-r1'));
  await race(A);dispatches(2,A,'synthetic-company-a-key',0);
  assert.deepEqual(await ledger(A),second);

  // The other tenant has an independent cap and cannot see A's reservations.
  await set(B,900,100000000,null);
  await race(B);dispatches(2,B,'synthetic-managed-key',1);
  assert.equal((await ledger(B)).length,1);assert.deepEqual(await ledger(A),second);
  const visible=await withTenant(pool,B,d=>d.query('SELECT count(*)::int AS n FROM public.workforce_model_budget WHERE company_id=$1',[A]),{appRole:'desk_app'});
  assert.equal(visible.rows[0].n,0);

  // With an explicit owner increase, all three lanes can complete using the
  // same BYOK key. This also proves the positive Smart Task path, regardless
  // of which lane won the earlier races.
  await set(A,10000,10000,2);mode='success';
  for(const lane of lanes){
   const result=await ask(A,lane);
   if(lane==='smart_task')assert.equal(result,6);else assert.equal(result.ok,true);
  }
  dispatches(3,A,'synthetic-company-a-key',3);
  const final=await ledger(A);
  assert.equal(final.length,5);
  assert.deepEqual(final.filter(r=>r.outcome==='success').map(r=>r.pool).sort(),[...lanes].sort());
  assert.ok(final.filter(r=>r.outcome==='success').every(r=>r.funding_mode==='byok'&&r.tokens===14&&r.micros===14));
  assert.ok(total(final,'tokens')<=10000&&total(final,'micros')<=10000);

  // Revocation affects every pool immediately and never falls back to Titan.
  await keys.change(A,owner(A),{action:'disable',expectedRevision:2});
  await race(A);dispatches(6,A,'synthetic-company-a-key',0);
  assert.deepEqual(await ledger(A),final);
  assert.equal((await ledger(B)).length,1);
  const summary=await budgets.readUsage(A,owner(A));
  assert.equal(summary.accountedTokens,String(total(final,'tokens')));
  assert.equal(summary.accountedAudMicros,String(total(final,'micros')));
  assert.equal(summary.unobservedAttempts,'2');
  assert.equal(summary.pendingAttempts,'0');
  assert.equal(summary.unknownCurrencyAttempts,'0');
  assert.equal(summary.budget.revision,3);
  // A differently cased representation of the same UUID must contend for
  // the canonical lock used by cap writers and model reservations.
  await db.query('BEGIN');
  let pendingUsage;
  try {
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[A]);
   pendingUsage=budgets.readUsage(A.toUpperCase(),owner(A));
   // Attach a rejection observer immediately; retain the original promise for assertions.
   void pendingUsage.catch(()=>{});
   let waited=false;
   for(let n=0;n<200;n++){
    const waiters=await db.query("SELECT count(*)::int AS n FROM pg_locks waiter JOIN pg_locks holder ON waiter.locktype=holder.locktype AND waiter.database=holder.database AND waiter.classid=holder.classid AND waiter.objid=holder.objid AND waiter.objsubid=holder.objsubid WHERE holder.pid=pg_backend_pid() AND holder.locktype='advisory' AND holder.granted AND NOT waiter.granted AND waiter.pid<>holder.pid");
    if(waiters.rows[0].n>0){waited=true;break;}
    await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.ok(waited,'equivalent uppercase UUID must wait for the canonical company lock');
   await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');if(pendingUsage)await pendingUsage.catch(()=>{});throw error;}
  const upper=await pendingUsage;
  assert.equal(upper.accountedTokens,summary.accountedTokens);
  assert.equal(upper.accountedAudMicros,summary.accountedAudMicros);
  assert.deepEqual(upper.budget,summary.budget);
  await assert.rejects(budgets.readUsage(A,owner(B)),{code:'42501'});
  const other=await budgets.readUsage(B,owner(B));
  assert.equal(other.accountedTokens,String(total(await ledger(B),'tokens')));
  // Unclassified legacy and previous-month entries must not be presented as AUD.
  const insertLegacy=day=>db.query(`INSERT INTO public.workforce_model_budget
   (company_id,run_id,call_id,attempt,model,budget_day,max_input_tokens,max_output_tokens,input_price_micros,output_price_micros,accounted_tokens,accounted_micros,pool)
   VALUES($1,'legacy-fixture',$2,1,'approved',$3::date,10,4,1000000,1000000,14,14,'assistant')`,[A,randomUUID(),day]);
  await insertLegacy(summary.day);
  const previous=(await db.query("SELECT to_char(date_trunc('month',$1::date)-interval '1 day','YYYY-MM-DD') AS day",[summary.day])).rows[0].day;
  await insertLegacy(previous);
  const mixed=await budgets.readUsage(A,owner(A));
  assert.equal(mixed.accountedTokens,String(total(final,'tokens')+14));
  assert.equal(mixed.accountedAudMicros,summary.accountedAudMicros);
  assert.equal(mixed.unknownCurrencyAttempts,'1');
  assert.equal(mixed.unobservedAttempts,'3');
  assert.equal(mixed.pendingAttempts,'1');
 }finally{await pool.end();await db.end();await scratch.drop();}
});
