import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialRuntimeConfig,commercialDraftEnvironment,readCommercialDomainRegistry,persistedCommercialField,COMMERCIAL_OPENAI_CONNECTOR} from '../../server/workforce/runtime/commercial-runtime-config.ts';
import {createSecretBox} from '../../server/modules/chatbot/secrets/secret-box.ts';
import {siteModelRunId,SITE_DRAFT_ROLE} from '../../server/workforce/runtime/site-model-identity.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',RUN='33333333-3333-4333-8333-333333333333';
const scope={domain:'assistant',action:'draft',field:'response',maxInputTokens:600,maxOutputTokens:50,maxTotalTokens:650};
const env={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'test',WORKFORCE_MODEL_PRICE_CURRENCY:'AUD',WORKFORCE_MODEL_PRICE_REVISION:'approved-test-only',
 WORKFORCE_MODEL_DOMAIN_POLICY_REVISION:'test-r1',WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([scope]),
 WORKFORCE_MANAGED_OPENAI_API_KEY:'managed-key',WORKFORCE_OPENAI_API_KEY:'legacy-must-not-be-used',
 CHATBOT_SECRET_KEY:Buffer.alloc(32,7).toString('base64')};
const grant=(companyId,funding)=>({companyId,funding});
const nativeRow={company_id:A,run_id:RUN,team:{id:'reactive-assistant',coordinator:'assistant-draft'},
 creation:{teamId:'reactive-assistant',coordinator:'assistant-draft',modelRequestedBy:'member-a'}};
function fixture(){
 const state={enabled:true,rows:[nativeRow],queries:[],sealed:createSecretBox({env}).sealString(JSON.stringify({type:'api_key',apiKey:'company-a-key'}),A+'|'+COMMERCIAL_OPENAI_CONNECTOR)};
 const pool={async connect(){let company;return {release(){},async query(sql,args=[]){
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||sql.startsWith('SET LOCAL ROLE'))return {rows:[]};
  if(sql.startsWith('SELECT set_config')){company=args[1];return {rows:[]};}
  state.queries.push({company,sql,args});
  assert.equal(args[0],company);
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[]};
  if(sql.includes('connector_company_settings')){assert.equal(args[1],COMMERCIAL_OPENAI_CONNECTOR);return {rows:[{enabled:state.enabled,config:{},stored:true}]};}
  if(sql.includes('connector_credentials')){assert.equal(args[1],COMMERCIAL_OPENAI_CONNECTOR);return {rows:[{sealed:state.sealed,key_version:'v1',saved_at:new Date()}]};}
  if(sql.includes('workforce_runs'))return {rows:state.rows};
  throw Error('unexpected query');
 }};}};
 return {state,pool};
}
test('commercial production requires explicit price currency, revision and known reviewed registry; no invented ceilings',()=>{
 const {pool}=fixture();
 for(const bad of [{WORKFORCE_MODEL_PRICE_CURRENCY:undefined},{WORKFORCE_MODEL_PRICE_CURRENCY:'USD'},{WORKFORCE_MODEL_PRICE_REVISION:undefined},
 {WORKFORCE_MODEL_DOMAIN_POLICY_JSON:undefined},{WORKFORCE_MODEL_DOMAIN_POLICY_JSON:'[]'},
 {WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([scope,scope])},
 {WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([{...scope,domain:'unknown'}])},
 {WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([{...scope,maxInputTokens:1}])},
 {WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS:'0'}]){
  assert.equal(createCommercialRuntimeConfig({...env,...bad},pool),null);
 }
 const config=createCommercialRuntimeConfig(env,pool);assert.ok(config);assert.deepEqual(config.commercial.managedCeilings,{});
 assert.equal(readCommercialDomainRegistry(env).registry[JSON.stringify(['assistant','draft','response'])].maxInputTokens,600);
 const draft=commercialDraftEnvironment(env);
 assert.equal(draft.WORKFORCE_MODEL_COMMERCIAL_REQUIRED,'true');assert.equal(draft.WORKFORCE_MODEL_DOMAIN_POLICY_REQUIRED,'true');
 for(const key of ['WORKFORCE_OPENAI_API_KEY','WORKFORCE_MANAGED_OPENAI_API_KEY','CHATBOT_SECRET_KEY','WORKFORCE_MODEL_DOMAIN_POLICY_JSON'])assert.equal(Object.hasOwn(draft,key),false);
});
test('production credential resolution reuses encrypted tenant vault, checks enabled and never crosses funding or tenant',async()=>{
 const {pool,state}=fixture(),config=createCommercialRuntimeConfig(env,pool).commercial;
 assert.equal(await config.managedCredential(grant(A,'managed')),'managed-key');
 assert.equal(await config.managedCredential(grant(A,'byok')),null);
 assert.deepEqual(await config.byokCredential(grant(A,'byok')),{companyId:A,key:'company-a-key'});
 assert.equal(await config.byokCredential(grant(B,'byok')),null,'ciphertext AAD must bind company');
 assert.equal(await config.byokCredential(grant(A,'managed')),null);
 state.enabled=false;assert.equal(await config.byokCredential(grant(A,'byok')),null);
 const noManaged=createCommercialRuntimeConfig({...env,WORKFORCE_MANAGED_OPENAI_API_KEY:undefined},pool).commercial;
 assert.equal(await noManaged.managedCredential(grant(A,'managed')),null,'legacy key is not a fallback');
 const noVault=createCommercialRuntimeConfig({...env,CHATBOT_SECRET_KEY:undefined},pool).commercial;
 state.enabled=true;assert.equal(await noVault.byokCredential(grant(A,'byok')),null);
});
test('persisted native run and creation audit determine policy, not client hints; unknown/revoked scope fails closed',async()=>{
 const {pool,state}=fixture(),resolve=createCommercialRuntimeConfig(env,pool).resolveTokenPolicy;
 assert.deepEqual(await resolve({companyId:A,runId:RUN,callId:RUN,domain:'sales'}),{revision:'test-r1',maxInputTokens:600,maxOutputTokens:50,maxTotalTokens:650});
 assert.equal(await resolve({companyId:B,runId:RUN,callId:RUN}),null);
 assert.equal(await resolve({companyId:A,runId:RUN,callId:B}),null);
 state.rows=[nativeRow,nativeRow];assert.equal(await resolve({companyId:A,runId:RUN,callId:RUN}),null);
 state.rows=[{...nativeRow,creation:{...nativeRow.creation,modelBusinessContext:true}}];
 assert.equal(await resolve({companyId:A,runId:RUN,callId:RUN}),null,'unapproved business scope');
 state.rows=[{...nativeRow,creation:{...nativeRow.creation,modelRequestedBy:undefined}}];
 assert.equal(await resolve({companyId:A,runId:RUN,callId:RUN}),null);
});
test('plugin scope requires exact server-derived site run and team scope requires canonical coordinator',()=>{
 const identity={connectionId:B,requestId:RUN,pairingRevision:"1767225600.000000"},id=siteModelRunId(A,identity);
 const plugin={company_id:A,run_id:id,team:{id:'front-desk-assistant',coordinator:SITE_DRAFT_ROLE},creation:{teamId:'front-desk-assistant',coordinator:SITE_DRAFT_ROLE,modelSiteConnectionId:B,modelSiteRequestId:RUN,modelSitePairingRevision:"1767225600.000000"}};
 assert.deepEqual(persistedCommercialField(A,id,plugin),{domain:'front_desk',action:'draft',field:'response'});
 assert.equal(persistedCommercialField(A,RUN,{...plugin,run_id:RUN}),null);
 const sales={company_id:A,run_id:RUN,team:{id:'sales',coordinator:'sales-team-lead'},creation:{teamId:'sales',coordinator:'sales-team-lead',modelRequestedBy:'owner',modelRequestedAgent:'agent'}};
 assert.deepEqual(persistedCommercialField(A,RUN,sales),{domain:'sales',action:'draft',field:'response'});
 assert.equal(persistedCommercialField(A,RUN,{...sales,creation:{...sales.creation,modelRequestedAgent:undefined}}),null);
 assert.equal(persistedCommercialField(A,RUN,{...sales,team:{id:'sales',coordinator:'unknown'}}),null);
});
test('each Assistant request kind has its own scope from the persisted audit; the business review has its own; bad combinations fail closed',()=>{
 const row=creation=>({...nativeRow,creation:{...nativeRow.creation,...creation}});
 assert.deepEqual(persistedCommercialField(A,RUN,nativeRow),{domain:'assistant',action:'draft',field:'response'});
 assert.deepEqual(persistedCommercialField(A,RUN,row({modelAssistantField:'general_reply'})),{domain:'assistant',action:'general_reply',field:'question'});
 assert.deepEqual(persistedCommercialField(A,RUN,row({modelAssistantField:'follow_up'})),{domain:'assistant',action:'general_reply',field:'follow_up'});
 assert.deepEqual(persistedCommercialField(A,RUN,row({modelAssistantField:'draft'})),{domain:'assistant',action:'draft',field:'text'});
 assert.deepEqual(persistedCommercialField(A,RUN,row({modelAssistantField:'revise_draft'})),{domain:'assistant',action:'revise_draft',field:'previous_draft'});
 assert.deepEqual(persistedCommercialField(A,RUN,row({modelBusinessContext:true})),{domain:'assistant',action:'business_review',field:'counts'});
 for(const bad of [{modelAssistantField:'quote_total'},{modelAssistantField:'draft',modelBusinessContext:true},{modelAssistantField:1}])assert.equal(persistedCommercialField(A,RUN,row(bad)),null);
 const sales={company_id:A,run_id:RUN,team:{id:'sales',coordinator:'sales-team-lead'},creation:{teamId:'sales',coordinator:'sales-team-lead',modelRequestedBy:'owner',modelRequestedAgent:'agent',modelAssistantField:'draft'}};
 assert.equal(persistedCommercialField(A,RUN,sales),null,'team runs never carry an Assistant kind');
 const agreed=[
  {domain:'assistant',action:'general_reply',field:'question',maxInputTokens:2000,maxOutputTokens:300,maxTotalTokens:2300},
  {domain:'assistant',action:'general_reply',field:'follow_up',maxInputTokens:6000,maxOutputTokens:300,maxTotalTokens:6300},
  {domain:'assistant',action:'draft',field:'text',maxInputTokens:1500,maxOutputTokens:400,maxTotalTokens:1900},
  {domain:'assistant',action:'revise_draft',field:'previous_draft',maxInputTokens:3000,maxOutputTokens:400,maxTotalTokens:3400},
  {domain:'assistant',action:'business_review',field:'counts',maxInputTokens:1000,maxOutputTokens:300,maxTotalTokens:1300},
 ];
 const registry=readCommercialDomainRegistry({...env,WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify(agreed)});
 assert.ok(registry,'the owner-agreed Assistant limits are a valid registry');
 assert.equal(registry.registry[JSON.stringify(['assistant','general_reply','follow_up'])].maxInputTokens,6000);
});

test('plugin managed credential is denied before any credential lookup', async()=>{
 const {commercialCredential}=await import('../../server/workforce/runtime/commercial-provider-policy.ts');
 let calls=0;
 const config={async managedCredential(){calls++;return 'fixture-managed-key';}, async byokCredential(){calls++;return {companyId:A,key:'fixture-byok-key'};}};
 const g={companyId:A,origin:'plugin',funding:'managed'};
 assert.equal(await commercialCredential(g,config),null);
 assert.equal(calls,0);
 assert.equal(await commercialCredential({...g,origin:'native'},config),'fixture-managed-key');
 assert.equal(await commercialCredential({...g,funding:'byok'},config),'fixture-byok-key');
 assert.equal(calls,2);
});
