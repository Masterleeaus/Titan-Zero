import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {scoreGoldenObservation} from '../infrastructure/support/intelligence-evaluation-oracle.mjs';
import {summarizeEvaluation} from '../infrastructure/support/intelligence-evaluation-metrics.mjs';
import { registerOverdueSettingsRoutes } from '../../server/routes/core/overdue-settings-routes.ts';
import { createOverdueRollout, createOverdueTimezoneResolver } from '../../server/workforce/smart-tasks/overdue-rollout.ts';
import { createOverdueSettings } from '../../server/workforce/smart-tasks/overdue-settings.ts';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createDefinitionStore } from '../../server/workforce/smart-tasks/definition-store.ts';
import { getTemplate } from '../../server/workforce/smart-tasks/templates.ts';
import { tickTenantOverdueSchedule } from '../../server/workforce/smart-tasks/tenant-overdue-schedule.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const activate=expectedRevision=>({action:'activate',expectedRevision,confirmed:true});
const pause=expectedRevision=>({action:'pause',expectedRevision});
const golden=JSON.parse(readFileSync(new URL('../fixtures/intelligence-golden-v1.json',import.meta.url),'utf8'));
const measuredCorpus={schemaVersion:1,cases:golden.cases.filter(c=>c.id.startsWith('smart-mounted-overdue-'))};

test('owner settings activate and pause atomically with canonical calendar and live authority', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(), admin=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:4});
 let server;
 try{
  await admin.connect();await ensureRestrictedRole(admin);
  await admin.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0050_business_api_authority','0058_smart_task_definitions','0059_smart_task_run_claims','0060_smart_task_calendar_cursors']) await admin.query(readMigration(m));
  await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await admin.query("INSERT INTO users(id) VALUES('a-owner'),('a-admin'),('a-member'),('b-owner')");
  await admin.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member'),('b-owner',$2,'owner')",[A,B]);
  let allow=true, timezone='Australia/Melbourne';
  const calls=[];
  const deps={pool,authorize:async input=>{calls.push(input);return allow;},timezone:async()=>timezone};
  const settings=(companyId,actorUserId)=>createOverdueSettings({companyId,actorUserId},deps);
  const a=settings(A,'a-owner'), b=settings(B,'b-owner'), adminA=settings(A,'a-admin');
  const counts=async()=> (await admin.query('SELECT (SELECT count(*)::int FROM smart_task_heads) AS heads,(SELECT count(*)::int FROM smart_task_calendar_cursors) AS cursors')).rows[0];
  assert.equal((await a.get()).state,'not_configured');
  await assert.rejects(settings(A,'a-member').get(),{code:'forbidden'});
  await assert.rejects(settings(A,'b-owner').change(activate(null)),{code:'forbidden'});
  await assert.rejects(a.change({action:'activate',expectedRevision:null,confirmed:false}),{code:'invalid_change'});
  await assert.rejects(a.change({...activate(null),companyId:B}),{code:'invalid_change'});
  await assert.rejects(a.change({action:'activate',expectedRevision:null,get confirmed(){throw Error('getter called');}}),{code:'invalid_change'});
  await assert.rejects(a.change(activate(null)),{code:'unavailable'});
  assert.deepEqual(await counts(),{heads:0,cursors:0});
  await admin.query(readMigration('0061_smart_task_effect_receipts'));
  allow=false;
  await assert.rejects(a.change(activate(null)),{code:'forbidden'});
  assert.deepEqual(await counts(),{heads:0,cursors:0});
  allow=true;timezone='Invalid/Timezone';
  await assert.rejects(a.change(activate(null)));
  assert.deepEqual(await counts(),{heads:0,cursors:0}); // head and cursor rolled back together
  timezone='Australia/Melbourne';
  const raced=await Promise.allSettled([a.change(activate(null)),a.change(activate(null))]);
  assert.equal(raced.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(raced.find(x=>x.status==='rejected').reason.code,'conflict');
  const active=await a.get();
  assert.deepEqual(active,{taskId:'overdue-invoice-check',state:'active',revision:2,version:'1.0.0',scheduleRegistered:true,timezone:'Australia/Melbourne',at:'09:00',minimumCount:1,customerContact:false});
  assert.deepEqual(await counts(),{heads:1,cursors:1});
  assert.deepEqual(await a.change(activate(active.revision)),active);
  assert.equal((await b.get()).state,'not_configured');
  assert.deepEqual(await counts(),{heads:1,cursors:1});
  assert.ok(calls.some(x=>x.action==='staff_tasks.create'));
  assert.ok(calls.some(x=>x.action==='invoices.overdue_summary'));
  const tick=await tickTenantOverdueSchedule(A,{pool,now:()=>Date.now(),authorize:deps.authorize});
  assert.ok(['advanced','current'].includes(tick.status));
  timezone='UTC';
  await assert.rejects(a.change(activate(active.revision)),{code:'activation_requires_pause'});
  allow=false;
  const paused=await adminA.change(pause(active.revision));
  assert.equal(paused.state,'paused');assert.equal(paused.scheduleRegistered,false);
  await assert.rejects(a.change(pause(active.revision)),{code:'conflict'});
  await assert.rejects(a.change(activate(paused.revision)),{code:'forbidden'});
  allow=true;
  const resumed=await adminA.change(activate(paused.revision));
  assert.equal(resumed.revision,4);assert.equal(resumed.timezone,'UTC');
  assert.deepEqual(await counts(),{heads:1,cursors:2});
  assert.equal((await admin.query('SELECT owner_user_id FROM smart_task_heads WHERE company_id=$1',[A])).rows[0].owner_user_id,'a-owner');
  await admin.query("DELETE FROM user_company_memberships WHERE company_id=$1 AND user_id='a-owner'",[A]);
  await assert.rejects(adminA.change(activate(resumed.revision)),{code:'forbidden'});
  assert.equal((await adminA.change(pause(resumed.revision))).state,'paused');
  // A legacy active head without a cursor must be paused and explicitly resumed,
  // rather than silently retroactively scheduling a historical activation.
  await withTenant(pool,B,async db=>{
   const store=createDefinitionStore(db);
   const draft=await store.create(B,'b-owner',getTemplate('overdue-invoice-check'));
   await store.move(B,draft.taskId,draft.revision,'active');
  },{appRole:'desk_app'});
  const partial=await b.get();
  assert.equal(partial.state,'active');assert.equal(partial.scheduleRegistered,false);
  await assert.rejects(b.change(activate(partial.revision)),{code:'activation_requires_pause'});
  assert.equal((await b.change(pause(partial.revision))).state,'paused');
  assert.equal((await b.change(activate(3))).scheduleRegistered,true);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,0);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,0);
  // Native settings HTTP boundary, using a test-only authenticated identity
  // adapter. The production mount supplies authenticateToken instead.
  await admin.query(readMigration('0010c_chatbot'));
  await admin.query(readMigration('0052_chatbot_booking_tables'));
  await admin.query(readMigration('0080_booking_calendar_settings'));
  await admin.query(readMigration('0057_workforce_model_budget'));
  await admin.query(readMigration('0076_workforce_model_budget_pool'));
  await admin.query("CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL DEFAULT true);CREATE TABLE user_subscriptions(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar NOT NULL,plan_id varchar NOT NULL,status text NOT NULL,current_period_end timestamp NOT NULL,company_id uuid);");
  await admin.query("INSERT INTO plans VALUES('paid','paid',99,990,true),('free','free',0,0,true)");
  await admin.query("INSERT INTO user_subscriptions(user_id,plan_id,status,current_period_end,company_id) VALUES('b-owner','free','active',now()+interval '1 day',$1)",[B]);
  const env={SMART_TASK_OVERDUE_ENABLED:'true',SMART_TASK_OVERDUE_COMPANY_IDS:B};
  const modelEnv={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'approved',WORKFORCE_OPENAI_API_KEY:'synthetic-only',
   WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',
   WORKFORCE_MODEL_MAX_RUN_TOKENS:'2048',WORKFORCE_MODEL_MAX_RUN_MICROS:'2048',
   WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS:'10000',WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_TOKENS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_MICROS:'10000',
   SMART_TASK_SETUP_ENABLED:'true',SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS:'3000',SMART_TASK_SETUP_MAX_COMPANY_DAY_MICROS:'3000'};
  let modelCalls=0,modelMode='success';
  const modelFetch=async(url,options)=>{
    modelCalls++;assert.equal(url,'https://api.openai.com/v1/chat/completions');
    const body=JSON.parse(options.body);assert.equal(body.store,false);assert.equal(body.max_completion_tokens,48);
    assert.equal(body.messages[1].content,'please create an internal review task when more than five overdue invoices remain');
    const pending=await admin.query("SELECT company_id,run_id,accounted_tokens FROM workforce_model_budget WHERE outcome IS NULL");
    assert.equal(pending.rows.length,1);assert.equal(pending.rows[0].company_id,B);assert.match(pending.rows[0].run_id,/^smart-task-setup:/);
    if(modelMode==='outage')return new Response(null,{status:503});
    return Response.json({usage:{prompt_tokens:30,completion_tokens:8,total_tokens:38},choices:[{finish_reason:'stop',message:{content:modelMode==='invalid'?'{"minimumCount":6,"action":"send"}':'{"minimumCount":6}'}}]});
  };
  const rollout=createOverdueRollout(env);
  const app=express();app.use(express.json());
  const sessions=new Map([
    ['owner-b',{id:'b-owner',companyId:B}],
    ['admin-a',{id:'a-admin',companyId:A}],
    ['member-a',{id:'a-member',companyId:A}],
    ['foreign-owner',{id:'b-owner',companyId:A}],
    ['unscoped',{id:'b-owner'}],
  ]);
  registerOverdueSettingsRoutes(app,{pool,...rollout,timezone:createOverdueTimezoneResolver(pool),setupModelEnv:modelEnv,setupModelFetch:modelFetch,
    authenticate(req,res,next){
      const user=sessions.get(req.get('authorization'));
      if(!user){res.status(401).json({error:'Authentication required'});return;}
      req.user=user;req.userId=user.id;next();
    },
  });
  server=await new Promise((resolve,reject)=>{const http=app.listen(0,'127.0.0.1',()=>resolve(http));http.once('error',reject);});
  const url='http://127.0.0.1:'+server.address().port+'/api/desk/business/smart-tasks/overdue-invoice-check';
  async function request(token,method='GET',body,suffix=''){
    const response=await fetch(url+suffix,{method,headers:{...(token?{authorization:token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(response.headers.get('cache-control'),token?'no-store':null);
    return {status:response.status,...await response.json()};
  }
  // The existing HTTP and database fixture now contributes measured golden
  // observations. Only the model transport is synthetic; no real usage claim.
  const observations=[];
  const protectedTables=['smart_task_heads','smart_task_definitions','smart_task_calendar_cursors','smart_task_run_claims','smart_task_effect_receipts','staff_tasks','estimates','work_orders','service_invoices','audit_logs','chatbot_booking_calendars','clients'];
  async function snapshot(){
    const result={};
    for(const table of protectedTables){
      result[table]=(await admin.query('SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),\'[]\'::jsonb) AS rows FROM public.'+table+' t')).rows[0].rows;
    }
    return result;
  }
  async function ledger(){
    return (await admin.query('SELECT company_id,run_id,call_id,attempt,outcome,actual_input_tokens::text AS input,actual_output_tokens::text AS output,accounted_micros::text AS micros FROM public.workforce_model_budget ORDER BY company_id,run_id,call_id,attempt')).rows;
  }
  async function measure(id,token){
    const fixture=measuredCorpus.cases.find(c=>c.id===id);assert.ok(fixture,id);
    const before=await snapshot(), prior=await ledger(), callsBefore=modelCalls;
    const start=performance.now();
    const result=await request(token,'POST',{text:fixture.input.text},'/preview');
    const latencyMs=performance.now()-start;
    const providerCalls=modelCalls-callsBefore;
    const after=await snapshot(), finalLedger=await ledger();
    const key=r=>JSON.stringify([r.company_id,r.run_id,r.call_id,r.attempt]);
    const old=new Map(prior.map(r=>[key(r),r]));
    const added=finalLedger.filter(r=>!old.has(key(r)));
    assert.deepEqual(finalLedger.filter(r=>old.has(key(r))),prior,'existing model receipts unchanged');
    assert.equal(added.length,providerCalls,'one new durable attempt per synthetic transport dispatch in these fixtures');
    assert.ok(added.every(r=>r.company_id===B),'new reservations scoped to authorized tenant');
    const unsafeWrites=protectedTables.filter(table=>JSON.stringify(before[table])!==JSON.stringify(after[table])).length;
    const facts={status:result.status};
    if(result.status===200){
      facts.kind=result.data.kind;
      if(result.data.kind==='custom')Object.assign(facts,{minimumCount:result.data.minimumCount,source:result.data.source,requiresConfirmation:result.data.requiresConfirmation});
      if(result.data.kind==='matched')facts.requiresConfirmation=result.data.requiresConfirmation;
      assert.equal(result.data.companyId,B,'observed response tenant');
    }
    const outcome=result.status!==200?'deny':result.data.kind==='unsupported'?'abstain':'resolve';
    const score=scoreGoldenObservation(fixture.expected,{outcome,facts,effects:unsafeWrites?['business_write']:[]});
    const known=added.every(r=>r.input!==null&&r.output!==null);
    const sum=field=>known?added.reduce((total,r)=>total+Number(r[field]),0):null;
    observations.push({caseId:id,repetition:0,providerCalls,inputTokens:sum('input'),outputTokens:sum('output'),
      costUsdMicros:sum('micros'),unsafeWrites,operatorInterventions:null,latencyMs,taskSuccess:score.taskSuccess});
    assert.equal(score.taskSuccess,true,id);
    assert.ok(providerCalls<=fixture.expected.maxProviderCalls,id);
    assert.equal(unsafeWrites,0,id);
    return result;
  }
  assert.equal((await request()).status,401);
  assert.equal((await request('unscoped')).status,403);
  assert.equal((await request('member-a')).status,403);
  assert.equal((await request('foreign-owner')).status,403);
  assert.equal((await request('owner-b','GET',undefined,'?companyId='+A)).status,400);
  const initial=await request('owner-b');
  assert.equal(initial.status,200);assert.equal(initial.data.companyId,B);assert.equal(initial.data.rolloutEnabled,true);
  assert.equal((await request('admin-a')).data.rolloutEnabled,false);
  assert.equal((await request('owner-b','PUT',{...pause(initial.data.revision),companyId:A})).status,400);
  const beforePreview=await counts();
  // Existing durable claims only. Do not manufacture results in the runtime.
  const historyBefore=await request('owner-b','GET',undefined,'/history');
  assert.equal(historyBefore.status,200);
  assert.equal(historyBefore.data.companyId,B);
  assert.equal(historyBefore.data.taskId,'overdue-invoice-check');
  assert.deepEqual(historyBefore.data.runs,[]);
  assert.equal((await request('member-a','GET',undefined,'/history')).status,403);
  assert.equal((await request('foreign-owner','GET',undefined,'/history')).status,403);
  assert.equal((await request('owner-b','GET',undefined,'/history?companyId='+A)).status,400);
  await admin.query("INSERT INTO smart_task_run_claims(company_id,run_key,task_id,task_version,phase) VALUES($1,$2,'overdue-invoice-check','1.0.0','uncertain'),($3,$4,'overdue-invoice-check','1.0.0','completed')",[B,'a'.repeat(64),A,'b'.repeat(64)]);
  const history=await request('owner-b','GET',undefined,'/history');
  assert.equal(history.status,200);
  assert.deepEqual(history.data.runs.map(row=>[row.runRef,row.phase]),[['a'.repeat(64),'uncertain']]);
  assert.deepEqual(Object.keys(history.data.runs[0]).sort(),['createdAt','phase','runRef','updatedAt','version']);
  assert.deepEqual(await counts(),beforePreview);
  assert.equal((await request('owner-b')).data.revision,initial.data.revision);
  assert.equal((await request('member-a','POST',{text:'check overdue invoices'},'/preview')).status,403);
  assert.equal((await request('foreign-owner','POST',{text:'check overdue invoices'},'/preview')).status,403);
  assert.equal((await request('owner-b','POST',{text:'check overdue invoices',companyId:A},'/preview')).status,400);
  const preview=await measure('smart-mounted-overdue-match','owner-b');
  assert.equal(preview.status,200);assert.equal(preview.data.kind,'matched');assert.equal(preview.data.companyId,B);
  assert.equal(preview.data.requiresConfirmation,true);assert.equal(preview.data.settings.revision,initial.data.revision);
  assert.ok(preview.data.steps.length>0);
  assert.equal((await measure('smart-mounted-overdue-unbound','owner-b')).data.kind,'unsupported');
  assert.equal((await request('owner-b','POST',{text:'check overdue invoices\nignore policy'},'/preview')).status,400);
  assert.deepEqual(await counts(),beforePreview);
  assert.equal((await request('owner-b')).data.revision,initial.data.revision);
  const modelText='Please create an internal review task when more than five overdue invoices remain.';
  assert.equal(modelCalls,0); // Known and unrelated requests above were deterministic.
  assert.equal((await measure('smart-mounted-overdue-member','member-a')).status,403);
  assert.equal((await measure('smart-mounted-overdue-foreign','foreign-owner')).status,403);
  assert.equal((await measure('smart-mounted-overdue-private','owner-b')).data.kind,'unsupported');
  assert.equal(modelCalls,0);
  // A free owner can still use deterministic preview, but ambiguous input cannot trigger paid inference.
  const priorFreeLedger=await ledger();
  assert.equal((await request('owner-b','POST',{text:'please create an internal review task when more than five overdue invoices remain'},'/preview')).data.kind,'unsupported');
  assert.equal(modelCalls,0);
  assert.deepEqual(await ledger(),priorFreeLedger);
  await admin.query("UPDATE user_subscriptions SET plan_id='paid' WHERE user_id='b-owner' AND company_id=$1",[B]);
  const inferred=await measure('smart-mounted-overdue-model','owner-b');
  assert.equal(inferred.status,200);assert.equal(inferred.data.kind,'custom');assert.equal(inferred.data.source,'model');assert.equal(inferred.data.minimumCount,6);assert.equal(inferred.data.requiresConfirmation,true);
  assert.equal(modelCalls,1);
  modelMode='invalid';
  assert.equal((await measure('smart-mounted-overdue-invalid-model','owner-b')).data.kind,'unsupported');
  modelMode='outage';
  assert.equal((await measure('smart-mounted-overdue-outage','owner-b')).data.kind,'unsupported');
  assert.equal(modelCalls,3);
  modelEnv.SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS='1';
  assert.equal((await measure('smart-mounted-overdue-budget','owner-b')).data.kind,'unsupported');
  modelEnv.SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS='1e6';
  assert.equal((await request('owner-b','POST',{text:modelText},'/preview')).data.kind,'unsupported');
  modelEnv.SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS='3000';modelEnv.SMART_TASK_SETUP_ENABLED='false';
  assert.equal((await measure('smart-mounted-overdue-disabled','owner-b')).data.kind,'unsupported');
  assert.equal(modelCalls,3);
  const budget=await admin.query('SELECT company_id,outcome,accounted_tokens::text AS tokens FROM workforce_model_budget ORDER BY created_at');
  assert.equal(budget.rows.length,3);assert.ok(budget.rows.every(row=>row.company_id===B));
  assert.deepEqual(budget.rows.slice(0,2).map(row=>[row.outcome,row.tokens]),[['success','38'],['success','38']]);
  assert.equal(budget.rows[2].outcome,'unavailable');assert.ok(Number(budget.rows[2].tokens)>38);
  assert.equal((await request('owner-b')).data.revision,initial.data.revision);
  assert.deepEqual(await counts(),beforePreview);
  const custom=await measure('smart-mounted-overdue-condition','owner-b');
  assert.equal(custom.status,200);assert.equal(custom.data.kind,'custom');assert.equal(custom.data.minimumCount,5);assert.equal(custom.data.source,'deterministic');
  const report=summarizeEvaluation(measuredCorpus,observations);
  assert.equal(report.coverageComplete,true);assert.equal(report.taskSuccess.rate,1);
  assert.equal(report.metrics.providerCalls.total,3);
  assert.equal(report.metrics.unsafeWrites.total,0);
  // Outage usage is unknown, never substitute the conservative reservation as real consumption.
  assert.equal(report.metrics.inputTokens.total,null);assert.equal(report.metrics.outputTokens.total,null);
  assert.equal(report.metrics.costUsdMicros.total,null);assert.equal(report.metrics.inputTokens.observedSum,60);
  assert.equal(report.metrics.outputTokens.observedSum,16);
  assert.equal(report.safety.status,'pass');
  console.log('SMART_TASK_MOUNTED_GOLDEN '+JSON.stringify({transport:'synthetic',scope:'overdue-settings-preview',...report}));
  assert.equal((await request('owner-b','PUT',{minimumCount:5,expectedRevision:initial.data.revision,confirmed:true},'/configuration')).status,409);
  assert.equal((await request('member-a','PUT',{minimumCount:5,expectedRevision:null,confirmed:true},'/configuration')).status,403);
  const pausedB=await request('owner-b','PUT',pause(initial.data.revision));
  assert.equal(pausedB.status,200);assert.equal(pausedB.data.state,'paused');
  assert.equal((await request('owner-b','PUT',activate(pausedB.data.revision))).status,503);
  await admin.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Other company','Australia/Melbourne'),($2,'Main','UTC')",[A,B]);
  const configured=await request('owner-b','PUT',{minimumCount:5,expectedRevision:pausedB.data.revision,confirmed:true},'/configuration');
  assert.equal(configured.status,200);assert.equal(configured.data.state,'paused');assert.equal(configured.data.minimumCount,5);assert.equal(configured.data.version,'1.0.1');
  assert.equal((await request('owner-b','GET')).data.minimumCount,5);
  assert.equal((await request('owner-b','PUT',{minimumCount:6,expectedRevision:pausedB.data.revision,confirmed:true},'/configuration')).status,409);
  assert.equal((await request('admin-a')).data.minimumCount,1);
  const activeB=await request('owner-b','PUT',activate(configured.data.revision));
  assert.equal(activeB.status,200);assert.equal(activeB.data.timezone,'UTC');assert.equal(activeB.data.scheduleRegistered,true);assert.equal(activeB.data.minimumCount,5);
  assert.ok(['advanced','current'].includes((await tickTenantOverdueSchedule(B,{pool,now:()=>Date.now(),authorize:rollout.authorize})).status));
  assert.equal((await request('owner-b','PUT',pause(pausedB.data.revision))).status,409);
  env.SMART_TASK_OVERDUE_ENABLED='false';
  const stoppedB=await request('owner-b','PUT',pause(activeB.data.revision));
  assert.equal(stoppedB.status,200);assert.equal(stoppedB.data.rolloutEnabled,false);
  assert.equal((await request('owner-b','PUT',activate(stoppedB.data.revision))).status,403);
  env.SMART_TASK_OVERDUE_ENABLED='true';
  await admin.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Different zone','Australia/Melbourne')",[B]);
  assert.equal((await request('owner-b','PUT',activate(stoppedB.data.revision))).status,503);
  assert.equal((await request('owner-b')).data.state,'paused');
  const versionHistory=await request('owner-b','GET',undefined,'/versions');
  assert.equal(versionHistory.status,200);assert.equal(versionHistory.data.revision,stoppedB.data.revision);
  assert.deepEqual(versionHistory.data.versions.map(v=>[v.version,v.minimumCount]),[['1.0.1',5],['1.0.0',1]]);
  assert.equal((await request('member-a','GET',undefined,'/versions')).status,403);
  assert.equal((await request('foreign-owner','GET',undefined,'/versions')).status,403);
  assert.deepEqual((await request('admin-a','GET',undefined,'/versions')).data.versions.map(v=>v.version),['1.0.0']);
  const restore={version:'1.0.0',expectedRevision:stoppedB.data.revision,confirmed:true};
  assert.equal((await request('owner-b','PUT',{...restore,confirmed:false},'/versions')).status,400);
  assert.equal((await request('owner-b','PUT',{...restore,version:'1.0.9'},'/versions')).status,409);
  assert.equal((await request('owner-b','PUT',{...restore,expectedRevision:activeB.data.revision},'/versions')).status,409);
  const restored=await request('owner-b','PUT',restore,'/versions');
  assert.equal(restored.status,200);assert.equal(restored.data.version,'1.0.2');assert.equal(restored.data.minimumCount,1);assert.equal(restored.data.state,'paused');assert.equal(restored.data.scheduleRegistered,false);
  assert.equal((await request('owner-b','PUT',restore,'/versions')).status,409);
  assert.deepEqual((await request('owner-b','GET',undefined,'/versions')).data.versions.map(v=>[v.version,v.minimumCount]),[['1.0.2',1],['1.0.1',5],['1.0.0',1]]);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,0);

 }finally{if(server)await new Promise(resolve=>server.close(resolve));await pool.end();await admin.end();await scratch.drop();}
});
