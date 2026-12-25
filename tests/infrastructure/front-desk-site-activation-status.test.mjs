import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {createSiteActivationSnapshotReader,createSiteActivationStatusService,SITE_ACTIVATION_CONTRACT,TZFD_SITE_ACTIVATION_PATH} from '../../server/infrastructure/front-desk/site-activation-status.ts';
import {registerSiteActivationStatusRoute} from '../../server/routes/core/front-desk-site-activation-routes.ts';
import {sign} from '../../server/infrastructure/front-desk/contract.ts';
const co='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const idA='00000000-0000-4000-8000-000000000003',idB='00000000-0000-4000-8000-000000000004';
const A='a'.repeat(32),B='b'.repeat(32),keyA='1'.repeat(64),keyB='2'.repeat(64),rev='1767225601.123456';
const now=1767225601000;
const managedEnv={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'synthetic',WORKFORCE_MODEL_PRICE_CURRENCY:'AUD',WORKFORCE_MODEL_PRICE_REVISION:'synthetic-price',
 WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_MAX_RUN_TOKENS:'5000',WORKFORCE_MODEL_MAX_RUN_MICROS:'5000',
 WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([{domain:'front_desk',action:'draft',field:'response',maxInputTokens:2000,maxOutputTokens:256,maxTotalTokens:2256}]),
 WORKFORCE_MODEL_DOMAIN_POLICY_REVISION:'synthetic-domain',WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS:'20000000',WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS:'50000000',WORKFORCE_MANAGED_OPENAI_API_KEY:'synthetic-dedicated-key'};
const principal=(siteId=A,connectionId=idA,companyId=co,pairingRevision=rev)=>({kind:'front_desk_site',companyId,connectionId,siteId,pairingRevision});
const plan=(tier='agent_team',origin='plugin',funding='byok')=>({company_id:co,subscription_id:'sub',plan_id:'plan',features:{titan_zero_commercial:{catalogue_version:'2026-12-19',currency:'AUD',origin,funding,tier}}});
function fixture(env={...managedEnv}){
 const state={plans:[plan()],grants:new Map([[idA,{assistant:true,team:true}],[idB,{assistant:false,team:false}]]),budget:true,audCap:"1000000",enabled:true,calls:[]};
 const client={async query(sql,args=[]){state.calls.push({sql,args});if(sql.includes('company_ai_commercial_grants')){assert.equal(args[0],co);return {rows:state.plans};}
  if(sql.includes('tzfd_site_connections')){assert.match(sql,/FOR SHARE/);const [company,id,site,revision]=args;const expected=id===idA?A:id===idB?B:null;return {rows:company===co&&site===expected&&revision===rev&&state.grants.has(id)?[state.grants.get(id)]:[]};}
  if(sql.includes('company_ai_monthly_budgets'))return {rows:state.budget?[{company_id:co,monthly_tokens:'1000',monthly_aud_micros:state.audCap,revision:1}]:[]};
  if(sql.includes('connector_company_settings')){assert.doesNotMatch(sql,/sealed|key_version/);return {rows:[{enabled:state.enabled,config:{revision:1},stored:state.enabled}]};}
  if(/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/.test(sql))return {rows:[]};throw Error('unexpected query');},release(){}};
 const read=createSiteActivationSnapshotReader({async connect(){return client;}},env);
 return {state,read};
}
test('same company site A grant and B denied, paid tier separate, no key/budget reads on denied site',async()=>{
 const {state,read}=fixture();assert.deepEqual(await read(principal()),{plan_level:'agent_team',assistant_granted:true,team_granted:true,budget_configured:true,funding_mode:'byok',credential_configured:true});
 state.calls=[];assert.deepEqual(await read(principal(B,idB)),{plan_level:'agent_team',assistant_granted:false,team_granted:false,budget_configured:false,funding_mode:null,credential_configured:false});
 assert.ok(!state.calls.some(c=>/connector_credentials|monthly_budgets/.test(c.sql)));
 assert.equal(await read(principal(A,idA,co,'123')),null);assert.equal(await read(principal(B,idA)),null);
});
test('downgrade masks stale team grant; Free, invalid plugin-managed or ambiguous plan never reads configuration',async()=>{
 const {state,read}=fixture();state.plans=[plan('assistant')];assert.equal((await read(principal())).team_granted,false);
 for(const plans of [[],[plan('agent_team','plugin','managed')],[plan(),plan()]]){
  state.calls=[];state.plans=plans;assert.deepEqual(await read(principal()),{plan_level:'free',assistant_granted:false,team_granted:false,budget_configured:false,funding_mode:null,credential_configured:false});
  assert.ok(!state.calls.some(c=>/connector_credentials|monthly_budgets/.test(c.sql)));
 }
 state.plans=[plan()];state.enabled=false;state.budget=false;const result=await read(principal());assert.equal(result.credential_configured,false);assert.equal(result.budget_configured,false);
});
test('managed and BYOK reflect canonical eligible funding, never probe or fall back to another key',async()=>{
 const env={...managedEnv}, {state,read}=fixture(env);
 state.plans=[plan('agent_team','native','managed')];
 state.calls=[];assert.deepEqual(await read(principal()),{plan_level:'agent_team',assistant_granted:true,team_granted:true,budget_configured:true,funding_mode:'managed',credential_configured:true});
 assert.ok(!state.calls.some(c=>/connector_credentials|connector_company_settings/.test(c.sql)));
 env.WORKFORCE_MANAGED_OPENAI_API_KEY=undefined;env.WORKFORCE_OPENAI_API_KEY='legacy-must-not-be-used';
 assert.equal((await read(principal())).credential_configured,false);
 env.WORKFORCE_MANAGED_OPENAI_API_KEY='synthetic-dedicated-key';env.WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS='50000001';
 assert.equal((await read(principal())).credential_configured,false);
 env.WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS='50000000';env.WORKFORCE_MODEL_ENABLED='false';
 assert.equal((await read(principal())).credential_configured,false);
 env.WORKFORCE_MODEL_ENABLED='true';state.plans=[plan('assistant','native','byok')];
 assert.deepEqual(await read(principal()),{plan_level:'assistant',assistant_granted:true,team_granted:false,budget_configured:true,funding_mode:'byok',credential_configured:true});
});
test('mounted default-off and signed exact empty GET, replay, wrong site, repair and grant change fail closed',async t=>{
 const {state,read}=fixture();const bindings=new Map([[A,{id:idA,companyId:co,pairingRevision:rev,secretCiphertext:keyA}],[B,{id:idB,companyId:co,pairingRevision:rev,secretCiphertext:keyB}]]),nonces=new Set();let change=false;
 const service=createSiteActivationStatusService({store:{async findActiveBySite(site){return bindings.get(site)??null;},async useNonce(site,nonce){const n=site+nonce;if(nonces.has(n))return false;nonces.add(n);return true;}},crypto:{decrypt:x=>x},clock:()=>now,readSnapshot:async p=>{const result=await read(p);if(change)bindings.set(p.siteId,{...bindings.get(p.siteId),pairingRevision:'123'});return result;}});
 const app=express();registerSiteActivationStatusRoute(app,{enabled:false,rateLimiter:(_q,_r,next)=>next(),service});
 const srv=app.listen(0,'127.0.0.1');await new Promise(r=>srv.once('listening',r));t.after(()=>srv.close());const root='http://127.0.0.1:'+srv.address().port;
 const nonce=()=>randomBytes(16).toString('hex');const headers=(site=A,key=keyA,n=nonce(),timestamp=String(now/1000))=>({'X-TZFD-Contract':SITE_ACTIVATION_CONTRACT,'X-TZFD-Site':site,'X-TZFD-Timestamp':timestamp,'X-TZFD-Nonce':n,'X-TZFD-Signature':sign(key,timestamp,n,'')});
 assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers()})).status,404);
 registerSiteActivationStatusRoute(app,{enabled:true,rateLimiter:(_q,_r,next)=>next(),service});
 const h=headers();let res=await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:h});assert.equal(res.status,200);const text=await res.text();assert.equal(res.headers.get('x-tzfd-signature'),sign(keyA,res.headers.get('x-tzfd-timestamp'),h['X-TZFD-Nonce'],text));assert.equal(res.headers.get('cache-control'),'no-store');assert.deepEqual(JSON.parse(text),{contract:SITE_ACTIVATION_CONTRACT,site:A,plan_level:'agent_team',assistant_granted:true,team_granted:true,budget_configured:true,funding_mode:'byok',credential_configured:true});
 assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:h})).status,409);
 assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers(B,keyA)})).status,401);
 assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH+'?company='+other,{headers:headers()})).status,400);
 assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers(A,keyA,nonce(),String(now/1000-301))})).status,400);
 res=await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers(B,keyB)});assert.equal(res.status,200);assert.equal((await res.json()).assistant_granted,false);
 state.plans=[plan('assistant')];res=await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers()});assert.equal((await res.json()).team_granted,false);
 state.grants.set(idA,{assistant:false,team:false});res=await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers()});assert.equal((await res.json()).budget_configured,false);
 change=true;assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers()})).status,401);
 bindings.delete(A);assert.equal((await fetch(root+TZFD_SITE_ACTIVATION_PATH,{headers:headers()})).status,401);
});

test('signed serializer rejects inconsistent funding flags and never includes extra metadata',async()=>{
 const valid={plan_level:'assistant',assistant_granted:true,team_granted:false,budget_configured:true,funding_mode:'managed',credential_configured:true};
 const binding={id:idA,companyId:co,pairingRevision:rev,secretCiphertext:keyA};
 let snapshot=valid;
 const service=createSiteActivationStatusService({store:{async findActiveBySite(){return binding;},async useNonce(){return true;}},crypto:{decrypt:x=>x},clock:()=>now,readSnapshot:async()=>snapshot});
 const call=()=>{const nonce=randomBytes(16).toString('hex'),timestamp=String(now/1000);return service({'X-TZFD-Contract':SITE_ACTIVATION_CONTRACT,'X-TZFD-Site':A,'X-TZFD-Timestamp':timestamp,'X-TZFD-Nonce':nonce,'X-TZFD-Signature':sign(keyA,timestamp,nonce,'')});};
 for(const invalid of [{...valid,funding_mode:null},{...valid,funding_mode:'other'},{...valid,assistant_granted:false},{...valid,plan_level:'free'},{...valid,team_granted:true},{...valid,credential_configured:'true'}]){
  snapshot=invalid;assert.equal((await call()).status,503);
 }
 snapshot={...valid,key:'never-serialize',amount:123,remaining:12};const answer=await call();
 assert.equal(answer.status,200);assert.deepEqual(JSON.parse(answer.body),{contract:SITE_ACTIVATION_CONTRACT,site:A,...valid});
});
test('Free and ungranted sites never inspect managed environment or company configuration',async()=>{
 const env=new Proxy({}, {get(){throw Error('configuration read forbidden');}});
 const {state,read}=fixture(env);state.plans=[plan('assistant','native','managed')];
 assert.equal((await read(principal(B,idB))).funding_mode,null);
 state.plans=[];assert.equal((await read(principal())).credential_configured,false);
 assert.ok(!state.calls.some(c=>/connector_credentials|monthly_budgets/.test(c.sql)));
});

test('token-only site budget is incomplete without changing paid tier or key configuration',async()=>{
 const {state,read}=fixture();state.audCap=null;
 for(const [origin,funding] of [['plugin','byok'],['native','managed']]){
  state.plans=[plan('agent_team',origin,funding)];
  const snapshot=await read(principal());assert.equal(snapshot.budget_configured,false);assert.equal(snapshot.plan_level,'agent_team');
  assert.equal(snapshot.assistant_granted,true);assert.equal(snapshot.funding_mode,funding);assert.equal(snapshot.credential_configured,true);
 }
});
