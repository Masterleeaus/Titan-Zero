import test from 'node:test';
import assert from 'node:assert/strict';
import {createPluginCheckoutService, pluginCheckoutSalesOpen} from '../../server/engines/payment/plugin-checkout.ts';
const company='11111111-1111-4111-8111-111111111111',actor='synthetic-owner',site='22222222-2222-4222-8222-222222222222',rev='1767225600.000000',request='33333333-3333-4333-8333-333333333333';
function fixture({sales=false,current=true,pending=true,owner=true,closeDuringPlan=false}={}){
 let reads=0,provider=0;
 const features=tier=>({titan_zero_commercial:{catalogue_version:'2026-12-19',tier,funding:'byok',origin:'plugin',currency:'AUD'}});
 const pool={async query(sql,values){
  if(sql.includes('FROM public.user_company_memberships'))return {rows:owner?[{ok:1}]:[]};
  if(sql.includes('FROM public.plans WHERE is_active=true')){reads++;if(closeDuringPlan)sales=false;const tier=values[0];return {rows:[{id:tier,features:features(tier),is_active:true,monthly_price:tier==='assistant'?79:199,yearly_price:null,included_credits:0,use_system_pool:false,stripe_monthly_price_id:'price_synthetic'}]};}
  if(sql.includes('FROM public.tzfd_site_connections'))return {rows:[{connection_id:site,label:'Synthetic',pairing_revision:rev,assistant:true,team:true}]};
  if(sql.includes("i.state='completed'"))return {rows:current?[{actor_id:actor,connection_id:site,pairing_revision:rev,status:'active',cancel_at_period_end:false,features:features('assistant')}]:[]};
  if(sql.includes("state IN ('pending','ready')"))return {rows:pending?[{actor_id:actor,connection_id:site,pairing_revision:rev,tier:'agent_team',amount_cents:19900,request_id:request}]:[]};
  if(sql.includes("i.state='blocked'"))return {rows:[]};
  throw Error('Unexpected query: '+sql);
 }};
 const stopped=async()=>{provider++;throw Error('provider must not be called');};
 const service=createPluginCheckoutService({pool,salesOpen:()=>sales,gateway:stopped,customer:stopped,origin:'https://example.invalid'});
 return {service,reads:()=>reads,provider:()=>provider};
}
test('closed production discovery never reads a sale catalogue or emits legacy offers, preserves exact current/pending state',async()=>{
 assert.equal(pluginCheckoutSalesOpen({TITAN_ZERO_PLUGIN_CHECKOUT:'on'}),false);
 const f=fixture();const result=await f.service.list(company,actor);
 assert.deepEqual(result.options,[]);assert.equal(f.reads(),0);assert.equal(f.provider(),0);
 assert.deepEqual(result.subscription,{tier:'assistant',connectionId:site,pairingRevision:rev,status:'active',originalPayer:true,cancelAtPeriodEnd:false});
 assert.deepEqual(result.pending,{tier:'agent_team',connectionId:site,pairingRevision:rev,expectedMonthlyAud:199,requestId:request,consent:true});
 assert.equal(result.pendingOriginalPayer,true);
});
test('closed owner discovery stays scoped; test-only legacy offers disappear if gate changes while reading',async()=>{
 const denied=fixture({owner:false});await assert.rejects(denied.service.list(company,actor),{status:403,code:'owner_required'});assert.equal(denied.provider(),0);
 const f=fixture({sales:true,current:false,pending:false,closeDuringPlan:true});const result=await f.service.list(company,actor);assert.deepEqual(result.options,[]);assert.equal(f.provider(),0);
});
test('synthetic open fixture still returns only checked legacy available plans, without provider call',async()=>{
 const f=fixture({sales:true,current:false,pending:false});const result=await f.service.list(company,actor);assert.equal(result.options.length,2);assert.ok(result.options.every(x=>x.available===true));assert.equal(f.provider(),0);
});
