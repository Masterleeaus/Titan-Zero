// Local fake SQL denial checks; never open DB, touch keys, grant a plan or call a provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompanyByokKeyStore} from '../../server/workforce/runtime/company-byok-key.ts';
import {createTeamMorningBriefStore} from '../../server/workforce/runtime/team-morning-brief.ts';
const co='11111111-1111-4111-8111-111111111111', actor='owner-a';
const grant={companyId:co,subscriptionId:'sub',planId:'plan',tier:'agent_team',funding:'byok',origin:'native',currency:'AUD',catalogueVersion:'2026-12-19'};
const expected={enabled:true,timezone:'UTC',revision:1,actorId:actor};
function blockedPool(){
 const calls=[];
 return {calls,async connect(){return {release(){},async query(sql,args=[]){
  calls.push(sql);
  if(/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/.test(sql))return {rows:[]};
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[{}]};
  assert.equal(args[0],co);
  if(sql.includes('business_actor_role'))return {rows:[{role:'owner'}]};
  if(sql.includes('company_ai_commercial_grants'))return {rows:[{company_id:co,subscription_id:'sub',plan_id:'plan',features:{titan_zero_commercial:{catalogue_version:'2026-12-19',tier:'agent_team',funding:'byok',origin:'native',currency:'AUD'}}}]};
  if(sql.includes('company_ai_monthly_budgets'))return {rows:[{company_id:co,monthly_tokens:'1000',monthly_aud_micros:null,revision:1}]};
  if(sql.includes('connector_company_settings'))return {rows:[{enabled:false,stored:true,config:{revision:1}}]};
  if(sql.includes('workforce_team_morning_brief_settings')&&sql.startsWith('SELECT'))return {rows:[{enabled:true,timezone:'UTC',revision:1,actor_id:actor}]};
  assert.fail('unexpected SQL: '+sql);
 }};}};
}
test('token-only BYOK enable denial does not read key material or write',async()=>{
 const pool=blockedPool();
 await assert.rejects(createCompanyByokKeyStore(pool,{}).change(co,actor,{action:'enable',expectedRevision:1}),{code:'budget_required'});
 assert.ok(pool.calls.some(sql=>sql.includes('company_ai_monthly_budgets')));
 assert.ok(!pool.calls.some(sql=>/^(INSERT|UPDATE|DELETE)|SELECT sealed/.test(sql)));
});
test('token-only Team schedule enable, claim and authorization all deny without writing',async()=>{
 const pool=blockedPool(),store=createTeamMorningBriefStore(pool);
 await assert.rejects(store.set(co,actor,{enabled:true,timezone:'UTC',expectedRevision:1}),{code:'42501'});
 assert.equal(await store.claim(co,new Date('2026-12-23T09:30:00Z')),null);
 assert.equal(await store.authorized(co,expected,grant),false);
 assert.equal(pool.calls.filter(sql=>sql.includes('company_ai_monthly_budgets')).length,3);
 assert.ok(!pool.calls.some(sql=>/^(INSERT|UPDATE|DELETE)/.test(sql)));
});
