import test from 'node:test';
import assert from 'node:assert/strict';
import {createJobFromApprovedQuote} from '../../server/modules/business/quote-job-store.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const A=id(1),Q=id(2),J=id(3),C=id(4),P=id(5);
const quote=(more={})=>({id:Q,client_id:C,property_id:P,work_order_id:J,status:'approved',subtotal_cents:10000,tax_cents:1000,total_cents:11000,currency:'AUD',...more});
function db(responses){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});assert.ok(responses.length,'Unexpected query');return {rows:responses.shift()};}};}
test('existing linked job requires exact tenant and commercial evidence, without rewriting it',async()=>{
 const c=db([[quote()],[{id:J}]]);
 assert.deepEqual(await createJobFromApprovedQuote(c,A,Q,'New title'),{id:J,created:false});
 assert.equal(c.calls.length,2);
 assert.match(c.calls[0].sql,/FOR UPDATE/);
 assert.match(c.calls[1].sql,/company_id=\$1.*id=\$2.*client_id=\$3.*property_id IS NOT DISTINCT FROM \$4::uuid.*total_cents=\$5.*currency=\$6.*FOR SHARE/);
 assert.deepEqual(c.calls[1].args,[A,J,C,P,11000,'AUD']);
 assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
});
test('missing or contradictory job evidence fails closed without creating another job',async()=>{
 for(const evidence of [[],[{id:id(9)}]]){
  const c=db([[quote()],evidence]);
  await assert.rejects(createJobFromApprovedQuote(c,A,Q,'Clean'),/verified totals and currency/);
  assert.equal(c.calls.length,2);
  assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
 }
});
test('invalid quote totals or currency cannot acknowledge existing job or create a new one',async()=>{
 for(const bad of [{total_cents:11001},{subtotal_cents:2147483647,tax_cents:1,total_cents:2147483648},{tax_cents:-1},{currency:null},{currency:'aud'}]){
  for(const work_order_id of [J,null]){
   const c=db([[quote({...bad,work_order_id})]]);
   await assert.rejects(createJobFromApprovedQuote(c,A,Q,'Clean'),/verified totals and currency/);
   assert.equal(c.calls.length,1);
  }
 }
});
test('valid unlinked quote still creates and links a single job',async()=>{
 const c=db([[quote({work_order_id:null})],[{id:J}],[{id:Q}]]);
 assert.deepEqual(await createJobFromApprovedQuote(c,A,Q,' Clean '),{id:J,created:true});
 assert.deepEqual(c.calls[1].args,[A,C,P,'Clean',11000,'AUD',null]);
 assert.deepEqual(c.calls[2].args,[A,Q,J]);
});

test('new catalogue and multiline jobs retain approved scope; retry never rewrites existing scope',async()=>{
 const recorded={service_id:id(8),service_name:'Deep clean',service_version:3,duration_minutes:120,notes:'private'};
 const first=db([[quote({...recorded,work_order_id:null})],[{id:J}],[{id:Q}]]);
 await createJobFromApprovedQuote(first,A,Q,'Clean');
 assert.match(first.calls[1].sql,/currency,scope/);
 assert.equal(first.calls[1].args[6],'Approved service scope (quoted durations):\n1 × Deep clean — 120 min per unit');
 const replay=db([[quote(recorded)],[{id:J}]]);
 await createJobFromApprovedQuote(replay,A,Q,'Edited');
 assert.ok(replay.calls.every(c=>c.sql.startsWith('SELECT')));
 const multi=db([[quote({work_order_id:null,multiline_snapshot:{version:1,lines:[
  {id:id(9),serviceName:'Bathroom cleaning',serviceVersion:1,quantity:2,durationMinutes:30},
  {id:id(10),serviceName:'Kitchen cleaning',serviceVersion:4,quantity:1,durationMinutes:60}
 ]}})],[{id:J}],[{id:Q}]]);
 await createJobFromApprovedQuote(multi,A,Q,'Clean');
 assert.equal(multi.calls[1].args[6],'Approved service scope (quoted durations):\n2 × Bathroom cleaning — 30 min per unit\n1 × Kitchen cleaning — 60 min per unit');
});
test('invalid saved scope blocks new job before any write',async()=>{
 const c=db([[quote({work_order_id:null,service_id:id(8),service_name:'Clean',service_version:1,duration_minutes:0})]]);
 await assert.rejects(createJobFromApprovedQuote(c,A,Q,'Clean'),/scope requires reconciliation/);
 assert.equal(c.calls.length,1);
});

test('optional snapshot projection also supports older migration fixtures',async()=>{
 const c=db([[quote({work_order_id:null})],[{id:J}],[{id:Q}]]);
 await createJobFromApprovedQuote(c,A,Q,'Legacy');
 for(const col of ['service_id','service_name','service_version','duration_minutes','multiline_snapshot'])assert.ok(c.calls[0].sql.includes("to_jsonb(estimates)->")&&c.calls[0].sql.includes("'"+col+"' AS "+col));
 assert.equal(c.calls[1].args[6],null);
});
