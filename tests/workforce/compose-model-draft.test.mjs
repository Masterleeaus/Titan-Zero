import test from 'node:test';
import assert from 'node:assert/strict';
import { composeWorkforceRuntime, resetCompanySweepsForTests } from '../../server/workforce/runtime/compose.ts';
import { createMemoryRunStore } from '../../server/workforce/runtime/store.ts';
import { createBudgetLedger } from '../../server/workforce/runtime/budgets.ts';
import { runtimeHealth } from '../../server/workforce/runtime/health.ts';
import { createControlState } from '../../server/workforce/runtime/controls.ts';

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const draft={system:'private secret',prompt:'Draft a short reply',maxOutputTokens:20};
const team={id:'draft',name:'Draft',coordinator:'writer',members:['writer'],roles:{writer:{id:'writer',handoffTo:[],tools:[]}}};

// SQL test double for the actual tenant transaction and priced ledger adapters.
// The separate PostgreSQL model-provider regression covers real transactions/RLS.
function fixture(overrides={}){
 resetCompanySweepsForTests();
 const store=createMemoryRunStore(),rows=new Map(),pools=new WeakMap();
 let calls=0, allowed=true, revoke=false, unavailable=false; const sent=[];
 const pool={async connect(){
  let scope=null, pending=null;
  return {release(){},async query(sql,args=[]){
   if(sql==='BEGIN'){pending=new Map(rows);return {rows:[]};}
   if(sql==='COMMIT'){rows.clear();for(const [k,v] of pending)rows.set(k,v);return {rows:[]};}
   if(sql==='ROLLBACK'||sql.startsWith('SET LOCAL ROLE'))return {rows:[]};
   if(sql.startsWith('SELECT set_config')){scope=args[1];return {rows:[]};}
   if(sql.includes('current_setting'))return {rows:[{company_id:scope,isolation:'read committed'}]};
   if(sql.includes('pg_advisory_xact_lock'))return {rows:[{}]};
   if(sql.includes('clock_timestamp()'))return {rows:[{budget_day:'2026-12-15'}]};
   if(sql.startsWith('SELECT 1 FROM'))return {rows:[]};
   if(sql.startsWith('SELECT COALESCE')){
    let rt=0n,rm=0n,dt=0n,dm=0n;
    for(const row of pending.values()){
     if(row.companyId!==args[0])continue;
     if(row.runId===args[1]){rt+=row.tokens;rm+=row.micros;}
     if(pools.get(row)===args[4]&&row.day>=args[3]&&row.day<=args[2]){dt+=row.tokens;dm+=row.micros;}
    }
    return {rows:[{run_tokens:String(rt),run_micros:String(rm),period_tokens:String(dt),period_micros:String(dm)}]};
   }
   const key=JSON.stringify(args.slice(0,4));
   if(sql.startsWith('INSERT INTO public.workforce_model_budget')){
    assert.equal(scope,args[0]);
    if(pending.has(key))return {rows:[]};
    const row={companyId:args[0],runId:args[1],callId:args[2],attempt:args[3],tokens:BigInt(args[9]),micros:BigInt(args[10]),day:args[11],outcome:null};
    pools.set(row,args[12]);pending.set(key,row);
    return {rows:[{call_id:args[2]}]};
   }
   if(sql.startsWith('UPDATE public.workforce_model_budget')){
    const row=pending.get(key);
    if(!row||row.outcome!==null)return {rows:[]};
    const next={...row,outcome:args[4],tokens:BigInt(args[7]),micros:BigInt(args[8])};
    pools.set(next,pools.get(row));pending.set(key,next);
    return {rows:[{call_id:args[2]}]};
   }
   throw Error('Unexpected SQL: '+sql);
  }};
 }};
 const modelDraft={
  env:{WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_API_KEY:'synthetic-key',WORKFORCE_OPENAI_MODEL:'approved'},
  pool,policy:{model:'approved',inputMicrosPerMillion:1000000,outputMicrosPerMillion:1000000,maxRunTokens:500,maxRunMicros:500,caps:{assistant:{period:'month',maxTokens:10000,maxMicros:10000},team:{period:'month',maxTokens:10000,maxMicros:10000}}},
  authorize:async(co,id,call)=>co===A&&id===call&&allowed,
  authorizeActor:async(co,actor)=>co===A&&actor==='member-a'&&allowed,
  authorizeBusinessActor:async(co,actor)=>co===A&&actor==='member-a'&&allowed&&!overrides.denyBusiness,
  resolveTeamAgent:async(co,actor,team,role)=>co===A&&actor==='member-a'&&allowed&&team==='sales'&&role==='sales-team-lead'?'agent-sales':null,
  redact:(co,value)=>{assert.equal(co,A);return value.replaceAll('secret','[redacted]');},
  async fetch(url,options){
   calls++;
   sent.push(JSON.parse(options.body).messages[1].content);
   assert.equal(url,'https://api.openai.com/v1/chat/completions');
   assert.equal(JSON.parse(options.body).messages[0].content,'private [redacted]');
   assert.equal([...rows.values()].filter(r=>r.outcome===null).length,1);
   if(revoke)allowed=false;
   if(unavailable)return new Response(null,{status:503});
   return Response.json({usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},choices:[{finish_reason:'stop',message:{content:'answer secret'}}]});
  }
 };
 const deps={companyScope:A,store,catalogue:new Map([['writer',{id:'writer'}]]),
  approvalService:{async gateAction(){return {status:'pending',approval:{id:'a1'}};},async getApproval(){return null;},async markExecuted(){return null;}},
  readStore:{async listBookings(){return [];},async getBooking(){return null;},async listInvoices(){return [];},async getInvoice(){return null;},async listPayments(){return [];}},
  redact:value=>value,modelDraft,...overrides};
 if (overrides.actorMode) {
  delete deps.actorMode;
  Object.assign(modelDraft.env,{WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_MAX_RUN_TOKENS:'500',WORKFORCE_MODEL_MAX_RUN_MICROS:'500',WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS:'10000',WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_TOKENS:'10000',WORKFORCE_MODEL_TEAMS_MONTH_MICROS:'10000'});
 }
 delete deps.denyBusiness;
 const runtime=composeWorkforceRuntime(deps);
 async function queued(maxTokens=500,maxToolCalls=0){
  const result=await runtime.engine.createRun({companyId:A,team,budget:{maxTokens,maxToolCalls}});
  assert.equal(result.ok,true);return result.run;
 }
 return {runtime,store,rows,pools,queued,sent,calls:()=>calls,deny:()=>{allowed=false;},revoke:()=>{revoke=true;},unavailable:()=>{unavailable=true;}};
}
test('composed text draft uses persisted run identity and completes only after priced settlement',async()=>{
 const f=fixture(),run=await f.queued();
 assert.equal(runtimeHealth(f.runtime).dependencies.model,'CONFIGURED');
 assert.equal(typeof f.runtime.model.complete,'undefined');
 const results=await Promise.all([f.runtime.engine.startRun(A,run.id,draft),f.runtime.engine.startRun(A,run.id,draft)]);
 const successful=results.filter(r=>r.ok);
 assert.equal(successful.length,1);
 assert.equal(successful[0].run.status,'completed');
 assert.equal(successful[0].run.budget.tokensUsed,14);
 assert.deepEqual(successful[0].detail,{draft:'answer [redacted]',usage:{inputTokens:10,outputTokens:4,totalTokens:14}});
 assert.equal(f.calls(),1);
 assert.deepEqual([...f.rows.values()],[{companyId:A,runId:run.id,callId:run.id,attempt:1,tokens:14n,micros:14n,day:'2026-12-15',outcome:'success'}]);
 assert.equal((await f.runtime.engine.startRun(A,run.id,draft)).ok,false);
 assert.equal(f.calls(),1);
 const audit=JSON.stringify(await f.store.listAudit(A,run.id));
 assert.ok(audit.includes('model_draft_completed'));
 assert.ok(!audit.includes('private secret')&&!audit.includes('answer [redacted]'));
});
// #710 question trimming: optional context reaches the provider redacted, after the full prompt.
test('optional draft context passes through compose and invalid context never dispatches',async()=>{
 const f=fixture();
 const bad=await f.runtime.engine.startRun(A,(await f.queued()).id,{...draft,optionalContext:['ok','']});
 assert.equal(bad.ok,false);assert.equal(f.calls(),0);
 const run=await f.queued();
 const result=await f.runtime.engine.startRun(A,run.id,{...draft,optionalContext:['earlier secret turn']});
 assert.equal(result.ok,true);
 assert.deepEqual(f.sent,[draft.prompt+'\n\nearlier [redacted] turn']);
});

test('missing config, wrong company, invalid input, tool-capable run and authorization denial never dispatch',async()=>{
 const f=fixture(),run=await f.queued();
 assert.equal((await f.runtime.engine.startRun(B,run.id,draft)).reason,'model_authorization_denied');
 assert.equal((await f.runtime.engine.startRun(A,run.id)).reason,'model_input_required');
 assert.equal((await f.runtime.engine.startRun(A,run.id,{...draft,companyId:B})).ok,false);
 const toolRun=await f.queued(500,1);
 assert.equal((await f.runtime.engine.startRun(A,toolRun.id,draft)).reason,'model_run_not_supported');
 f.deny();
 assert.equal((await f.runtime.engine.startRun(A,run.id,draft)).reason,'model_authorization_denied');
 assert.equal((await f.store.getRun(A,run.id)).status,'queued');
 assert.equal(f.calls(),0);
 assert.equal(f.rows.size,0);
 const disabled=fixture({modelDraft:undefined});
 assert.equal(runtimeHealth(disabled.runtime).dependencies.model,'NOT CONFIGURED');
 assert.equal((await disabled.runtime.engine.startRun(A,'not-a-run',draft)).reason,'model_not_configured');
 const mixed=fixture({budgets:createBudgetLedger({maxToolCallsPerRun:1,maxTokensPerRun:500,maxSpendCentsPerRun:1,maxRunsPerCompanyPerDay:10,maxSpendCentsPerCompanyPerDay:10})});
 assert.equal(runtimeHealth(mixed.runtime).dependencies.model,'NOT CONFIGURED');
});
test('run cap refuses before dispatch; revoked delivery and provider outage retain ledger receipts',async()=>{
 const f=fixture(),run=await f.queued(100);
 const exhausted=await f.runtime.engine.startRun(A,run.id,draft);
 assert.equal(exhausted.reason,'budget_exhausted');
 assert.equal(exhausted.run.status,'budget_exhausted');
 assert.equal(f.calls(),0);
 assert.equal(f.rows.size,0);
 const g=fixture(),r=await g.queued();
 g.revoke();
 const revoked=await g.runtime.engine.startRun(A,r.id,draft);
 assert.equal(revoked.ok,false);
 assert.equal(revoked.run.status,'failed');
 assert.equal(revoked.detail,undefined);
 assert.equal(g.calls(),1);
 assert.equal([...g.rows.values()][0].outcome,'success');
 assert.equal([...g.rows.values()][0].tokens,14n);
 const h=fixture(),q=await h.queued();
 h.unavailable();
 const failed=await h.runtime.engine.startRun(A,q.id,draft);
 assert.equal(failed.reason,'unavailable');
 assert.equal(failed.run.status,'failed');
 assert.equal(h.calls(),1);
 assert.equal([...h.rows.values()][0].outcome,'unavailable');
 assert.ok([...h.rows.values()][0].tokens>20n);
 assert.equal((await h.runtime.engine.startRun(A,q.id,draft)).ok,false);
 assert.equal(h.calls(),1);
});

test('process-wide runtime binds a reactive draft to current actor and durable run without a roster',async()=>{
 const f=fixture({companyScope:undefined,actorMode:true,controls:{state:()=>createControlState()}});
 assert.equal(f.runtime.companyScope,null);
 assert.equal((await f.runtime.draftForActor(B,'member-a',draft)).ok,false);
 assert.equal((await f.runtime.draftForActor(A,'wrong-member',draft)).ok,false);
 const legacy=await f.queued();
 assert.equal((await f.runtime.engine.startRun(A,legacy.id,draft)).reason,'model_not_configured');
 assert.equal(f.calls(),0);
 const answer=await f.runtime.draftForActor(A,'member-a',draft);
 assert.equal(answer.ok,true);
 assert.equal(answer.run.status,'completed');
 assert.equal(f.calls(),1);
 const created=(await f.store.listAudit(A,answer.run.id)).find(e=>e.kind==='run.created');
 assert.equal(created.data.modelRequestedBy,'member-a');
 // Owner decision 18 December 2026: the Assistant and Agent Teams have separate monthly allowances.
 assert.deepEqual([...f.rows.values()].map(r=>f.pools.get(r)),['assistant']);
});

test('reactive actor revocation after dispatch suppresses the draft and keeps its settled receipt',async()=>{
 const f=fixture({companyScope:undefined,actorMode:true,controls:{state:()=>createControlState()}});
 f.revoke();
 const result=await f.runtime.draftForActor(A,'member-a',draft);
 assert.equal(result.ok,false);
 assert.equal(result.run.status,'failed');
 assert.equal(result.detail,undefined);
 assert.equal(f.calls(),1);
 assert.equal([...f.rows.values()][0].outcome,'success');
 assert.equal([...f.rows.values()][0].tokens,14n);
 const next=await f.runtime.draftForActor(A,'member-a',draft);
 assert.equal(next.reason,'model_authorization_denied');
 assert.equal(f.calls(),1);
});

test('team draft binds current coordinator and refuses unstaffed, foreign and post-MVP teams',async()=>{
 const f=fixture({companyScope:undefined,actorMode:true,controls:{state:()=>createControlState()},catalogue:new Map([['sales-team-lead',{id:'sales-team-lead'}],['operations-team-lead',{id:'operations-team-lead'}]])});
 for (const [co,actor,team] of [[B,'member-a','sales'],[A,'wrong-member','sales'],[A,'member-a','operations'],[A,'member-a','growth'],[A,'member-a',undefined]]) assert.equal((await f.runtime.draftForTeam(co,actor,team,draft)).ok,false);
 assert.equal(f.calls(),0);
 const answer=await f.runtime.draftForTeam(A,'member-a','sales',draft);
 assert.equal(answer.ok,true);
 assert.equal(answer.run.team.id,'sales');
 assert.equal(answer.run.budget.maxToolCalls,0);
 const created=(await f.store.listAudit(A,answer.run.id)).find(e=>e.kind==='run.created');
 assert.equal(created.data.modelRequestedAgent,'agent-sales');
 assert.equal(f.calls(),1);
 assert.deepEqual([...f.rows.values()].map(r=>f.pools.get(r)),['team']);
});
test('team authorization revoked during model dispatch suppresses delivery but retains priced receipt',async()=>{
 const f=fixture({companyScope:undefined,actorMode:true,controls:{state:()=>createControlState()},catalogue:new Map([['sales-team-lead',{id:'sales-team-lead'}]])});
 f.revoke();
 const result=await f.runtime.draftForTeam(A,'member-a','sales',draft);
 assert.equal(result.ok,false);
 assert.equal(result.detail,undefined);
 assert.equal(f.calls(),1);
 assert.equal([...f.rows.values()][0].outcome,'success');
});

test('business context draft reuses priced runtime, denies missing admin scope, and suppresses revoked delivery',async()=>{
 const denied=fixture({companyScope:undefined,actorMode:true,denyBusiness:true});
 assert.equal((await denied.runtime.draftForBusiness(A,'member-a',draft)).reason,'model_authorization_denied');
 assert.equal(denied.calls(),0);
 const f=fixture({companyScope:undefined,actorMode:true});
 const answer=await f.runtime.draftForBusiness(A,'member-a',draft);
 assert.equal(answer.ok,true);assert.equal(f.calls(),1);
 const event=(await f.store.listAudit(A,answer.run.id)).find(e=>e.kind==='run.created');
 assert.equal(event.data.modelBusinessContext,true);assert.equal(answer.run.budget.maxToolCalls,0);
 const revoked=fixture({companyScope:undefined,actorMode:true});revoked.revoke();
 const result=await revoked.runtime.draftForBusiness(A,'member-a',draft);
 assert.equal(result.ok,false);assert.equal(result.detail,undefined);assert.equal(revoked.calls(),1);
 assert.equal([...revoked.rows.values()][0].outcome,'success');
});

test('Assistant request kind is persisted in run.created only for reactive actor drafts; unknown kinds refuse before dispatch',async()=>{
 const f=fixture({companyScope:undefined,actorMode:true});
 for(const field of ['general_reply','follow_up','draft','revise_draft']){
  const answer=await f.runtime.draftForActor(A,'member-a',draft,field);
  assert.equal(answer.ok,true,field);
  const event=(await f.store.listAudit(A,answer.run.id)).find(e=>e.kind==='run.created');
  assert.equal(event.data.modelAssistantField,field);assert.equal(event.data.modelBusinessContext,undefined);
 }
 const plain=await f.runtime.draftForActor(A,'member-a',draft);
 assert.equal((await f.store.listAudit(A,plain.run.id)).find(e=>e.kind==='run.created').data.modelAssistantField,undefined);
 const before=f.calls();
 const bad=await f.runtime.draftForActor(A,'member-a',draft,'quote_total');
 assert.equal(bad.ok,false);assert.equal(f.calls(),before);
});
