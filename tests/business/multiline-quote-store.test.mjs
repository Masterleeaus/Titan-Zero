import test from 'node:test';
import assert from 'node:assert/strict';
import {createMultilineQuote} from '../../server/modules/business/multiline-quote-store.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const A=id(1),C=id(2),S=id(3),T=id(4),Q=id(5),L=id(6),M=id(7);
const request={clientId:C,creationKey:'multi',discountBps:1000,lines:[{id:L,serviceId:S,durationMinutes:60,quantity:2,discountBps:1000,taxBps:1000},{id:M,serviceId:T,durationMinutes:60,quantity:1,discountBps:0,taxBps:0}]};
const service=(id,rateCents,more={})=>({id,companyId:A,name:'Service '+id,pricingMode:'fixed',rateCents,currency:'AUD',active:true,version:2,...more});
const catalogue=[service(S,1000),service(T,500)];
function db(responses){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});assert.ok(responses.length,'Unexpected query');const next=responses.shift();return {rows:typeof next==='function'?next(args):next};}};}
const fresh=(rows=catalogue)=>db([[],[],[{id:C,transactionTime:new Date('2026-12-15')}],rows,args=>[{id:Q,companyId:A,clientId:C,propertyId:null,notes:null,expiresAt:null,currency:args[4],subtotalCents:args[5],taxCents:args[6],totalCents:args[7],multilineSnapshot:JSON.parse(args[10])}]]);
test('server prices, quantities, discounts, per-line tax and immutable snapshot are persisted in one estimate',async()=>{
 const c=fresh(),r=await createMultilineQuote(c,A,request);
 assert.equal(r.created,true);assert.deepEqual([r.quote.subtotalCents,r.quote.taxCents,r.quote.totalCents],[2070,162,2232]);
 assert.equal(r.quote.multilineSnapshot.lines[0].serviceVersion,2);
 assert.equal(r.quote.multilineSnapshot.lines[0].quoteDiscountMinor,180);
 assert.deepEqual(c.calls[0].args,[A+':quote:multi']);
 assert.deepEqual(c.calls[3].args,[A,[S,T]]);
 assert.match(c.calls[3].sql,/ORDER BY id FOR SHARE/);
 assert.match(c.calls[4].sql,/INSERT INTO estimates/);
});
test('replay uses historical snapshot; changed or single-service creation key conflicts',async()=>{
 const r=await createMultilineQuote(fresh(),A,request),c=db([[],[r.quote]]);
 assert.deepEqual(await createMultilineQuote(c,A,request),{created:false,quote:r.quote});assert.equal(c.calls.length,2);
 for(const [row,input] of [[r.quote,{...request,discountBps:0}],[{...r.quote,multilineSnapshot:null},request],[r.quote,{...request,lines:request.lines.map((l,i)=>i===0?{...l,quantity:3}:l)}]]){
  await assert.rejects(createMultilineQuote(db([[],[row]]),A,input),/creation key conflict/);
 }
});
test('missing catalogue, foreign scope, mixed currency or caller-supplied price cannot create quote',async()=>{
 assert.equal(await createMultilineQuote(fresh([catalogue[0]]),A,request),null);
 for(const rows of [[catalogue[0],service(T,500,{currency:'USD'})],[catalogue[0],service(T,500,{companyId:id(9)})]]){
  const c=fresh(rows);await assert.rejects(createMultilineQuote(c,A,request),/verified totals|Service unavailable/);assert.equal(c.calls.length,4);
 }
 for(const input of [{...request,lines:request.lines.map(l=>({...l,rateCents:1}))},{...request,lines:[request.lines[0],request.lines[0]]},{...request,lines:[{...request.lines[0],quantity:0}]}]){
  const c=db([]);await assert.rejects(createMultilineQuote(c,A,input),/Invalid/);assert.equal(c.calls.length,0);
 }
});
test('unknown customer and property fail closed, expiry and integer bounds enforced',async()=>{
 assert.equal(await createMultilineQuote(db([[],[],[]]),A,request),null);
 assert.equal(await createMultilineQuote(db([[],[],[{id:C,transactionTime:new Date()}],[]]),A,{...request,propertyId:id(9)}),null);
 await assert.rejects(createMultilineQuote(db([[],[],[{id:C,transactionTime:new Date('2026-12-15')}]]),A,{...request,expiresAt:new Date('2026-12-14')}),/expired/);
 await assert.rejects(createMultilineQuote(fresh([service(S,100000000)]),A,{...request,lines:[{...request.lines[0],quantity:1000000}]}),/pricing evidence/);
});

test('new multiline rows reject non-convertible labels, preserving historical snapshots',async()=>{
 const current=await createMultilineQuote(fresh(),A,request);
 for(const serviceName of ['Bad\nlabel','Bad\x7flabel','x'.repeat(201)]){
  const candidate=fresh([catalogue[0],service(T,500,{name:serviceName})]);
  await assert.rejects(createMultilineQuote(candidate,A,request),/verified totals and currency/);
  assert.equal(candidate.calls.length,4);
  const old={...current.quote,multilineSnapshot:{...current.quote.multilineSnapshot,
   lines:current.quote.multilineSnapshot.lines.map((line,index)=>index===1?{...line,serviceName}:line)}};
  const replay=db([[],[old]]);
  assert.deepEqual(await createMultilineQuote(replay,A,request),{created:false,quote:old});
  assert.equal(replay.calls.length,2);
 }
});
