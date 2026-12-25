import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantModelProvider } from '../../server/workforce/runtime/tenant-model-provider.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const env={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_MODEL_COMMERCIAL_REQUIRED:'true',WORKFORCE_OPENAI_MODEL:'approved',WORKFORCE_OPENAI_API_KEY:'must-not-fallback'};
const request={companyId:A,runId:'run',callId:'33333333-3333-4333-8333-333333333333',system:'system',prompt:'hello',maxOutputTokens:10};
function fixture(){
 const s={funding:'byok',tier:'assistant',origin:'native',grant:true,cap:5000,audCap:5000,rev:1,credential:true,key:'company-key',managedKey:'managed-key',managedCeiling:10000,fetches:[],reservations:[],settles:0,managedReads:0,byokReads:0,authorized:true,afterReserve:null};
 const pool={async connect(){let company;return {release(){},async query(sql,args=[]){
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||sql.startsWith('SET LOCAL ROLE'))return {rows:[]};
  if(sql.startsWith('SELECT set_config')){company=args[1];return {rows:[]};}
  if(sql.includes('current_setting'))return {rows:[{company_id:company,isolation:'read committed'}]};
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[{}]};
  if(sql.includes('company_ai_commercial_grants'))return {rows:s.grant?[{company_id:company,subscription_id:'sub',plan_id:'plan',features:{titan_zero_commercial:{catalogue_version:'2026-12-19',tier:s.tier,funding:s.funding,origin:s.origin,currency:'AUD'}}}]:[]};
  if(sql.includes('company_ai_monthly_budgets'))return {rows:s.cap===null&&s.audCap===null?[]:[{company_id:company,monthly_tokens:s.cap===null?null:String(s.cap),monthly_aud_micros:s.audCap===null?null:String(s.audCap),revision:s.rev}]};
  if(sql.includes('clock_timestamp()'))return {rows:[{budget_day:'2026-12-19'}]};
  if(sql.startsWith('SELECT COALESCE'))return {rows:[{run_tokens:'0',run_micros:'0',unresolved_run:'0',month_tokens:'0',month_aud_micros:'0',unresolved_company:'0',managed_micros:'0',unresolved:'0'}]};
  if(sql.startsWith('INSERT INTO public.workforce_model_budget')){s.reservations.push(args);if(s.afterReserve)s.afterReserve();return {rows:[{call_id:args[2]}]};}
  if(sql.startsWith('UPDATE public.workforce_model_budget')){s.settles++;return {rows:[{call_id:args[2]}]};}
  throw Error('unexpected SQL '+sql);
 }};}};
 const commercial={priceCurrency:'AUD',priceRevision:'approved-aud-r1',managedCeilings:{get assistant(){return s.managedCeiling;},get agent_team(){return s.managedCeiling;}},
  async managedCredential(){s.managedReads++;return s.managedKey;},
  async byokCredential(){s.byokReads++;return s.credential?{companyId:A,key:s.key}:null;}};
 const deps={pool,companyId:A,origin:'native',allowance:'assistant',commercial,
  policy:{model:'approved',inputMicrosPerMillion:1000000,outputMicrosPerMillion:1000000,maxRunTokens:2000,maxRunMicros:2000,caps:{}},
  authorize:async()=>s.authorized,redact:(_co,t)=>t,resolveTokenPolicy:async()=>({revision:'r1',maxInputTokens:1000,maxOutputTokens:10,maxTotalTokens:1010}),
  async fetch(_url,opt){s.fetches.push(opt.headers.Authorization??opt.headers.authorization);return Response.json({usage:{prompt_tokens:5,completion_tokens:2,total_tokens:7},choices:[{finish_reason:'stop',message:{content:'answer'}}]});}};
 return {s,deps,provider:()=>createTenantModelProvider(env,deps)};
}
test('commercial provider uses explicit BYOK or managed credential and commercial ledger',async()=>{
 for(const funding of ['byok','managed']){
  const f=fixture();f.s.funding=funding;
  assert.equal((await f.provider().complete(request)).ok,true);
  assert.equal(f.s.reservations.length,1);assert.equal(f.s.reservations[0][13],funding);
  assert.equal(f.s.reservations[0][14],'AUD');assert.equal(f.s.settles,1);
  assert.equal(f.s.fetches.length,1);assert.equal(f.s.fetches[0],funding==='byok'?'Bearer company-key':'Bearer managed-key');
  assert.equal(funding==='byok'?f.s.managedReads:f.s.byokReads,0);
 }
});
test('missing cap, grant, credential, internal managed ceiling, plugin-bought managed plan and wrong tier deny zero transport',async()=>{
 for(const modify of [f=>{f.s.cap=null;f.s.audCap=null;},f=>{f.s.grant=false;},f=>{f.s.credential=false;},f=>{f.s.funding='managed';f.s.managedCeiling=0;},f=>{f.s.origin='plugin';f.s.funding='managed';},f=>{f.s.origin='plugin';f.s.funding='managed';f.deps.origin='plugin';},f=>{f.deps.allowance='team';},f=>{f.deps.commercial.byokCredential=async()=>({companyId:B,key:'other-key'});},f=>{f.s.authorized=false;}]){
  const f=fixture();modify(f);assert.equal((await f.provider().complete(request)).ok,false);assert.equal(f.s.fetches.length,0);assert.equal(f.s.reservations.length,0);
 }
 const f=fixture();assert.equal(createTenantModelProvider(env,{...f.deps,commercial:undefined}),null);
 assert.equal(createTenantModelProvider(env,{...f.deps,resolveTokenPolicy:undefined}),null);
});
test('revocation, key rotation or owner budget revision during reservation prevents dispatch',async()=>{
 for(const alter of [s=>{s.grant=false;},s=>{s.key='rotated-key';},s=>{s.rev++;},s=>{s.audCap=null;s.rev++;},s=>{s.authorized=false;}]){
  const f=fixture();f.s.afterReserve=()=>alter(f.s);
  assert.equal((await f.provider().complete(request)).ok,false);
  assert.equal(f.s.reservations.length,1);assert.equal(f.s.settles,1);assert.equal(f.s.fetches.length,0);
 }
});
test('owner token cap blocks the commercial reservation and there is no legacy fallback',async()=>{
 const f=fixture();f.s.cap=1;
 assert.equal((await f.provider().complete(request)).ok,false);
 assert.equal(f.s.reservations.length,0);assert.equal(f.s.fetches.length,0);
});
test('per-run commercial cost cap refuses before provider transport',async()=>{
 const f=fixture();f.deps.policy.maxRunMicros=1;
 assert.equal((await f.provider().complete(request)).ok,false);
 assert.equal(f.s.reservations.length,0);
 assert.equal(f.s.fetches.length,0);
});

test('one plan covers the app and Front Desk: grant origin need not match the request, funding follows the plan',async()=>{
 for(const [granted,funding,asked] of [['native','managed','plugin'],['native','byok','plugin'],['plugin','byok','native'],['plugin','byok','plugin']]){
  const f=fixture();f.s.origin=granted;f.s.funding=funding;f.deps.origin=asked;
  const result=await f.provider().complete(request);
  assert.equal(result.ok,true,`${granted} ${funding} plan, ${asked} request`);
  assert.equal(f.s.fetches.length,1);assert.equal(f.s.fetches[0],funding==='byok'?'Bearer company-key':'Bearer managed-key');
  assert.equal(f.s.reservations[0][13],funding);
 }
});

test('commercial AUD cap denial never reads credentials or reserves or dispatches',async()=>{
 for(const funding of ['byok','managed']) for(const audCap of [null,0,-1,0.5,Number.MAX_SAFE_INTEGER+1]){
  const f=fixture();f.s.funding=funding;f.s.audCap=audCap;
  f.deps.fetch=async()=>{assert.fail('transport forbidden');};
  assert.equal((await f.provider().complete(request)).ok,false);
  assert.equal(f.s.reservations.length,0);assert.equal(f.s.managedReads,0);assert.equal(f.s.byokReads,0);
 }
});
