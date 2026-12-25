import test from 'node:test';
import assert from 'node:assert/strict';
import {previewLocalMultilineQuote} from '../../server/modules/business/multiline-quote-preview.mjs';
import {createMultilineQuote} from '../../server/modules/business/multiline-quote-store.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const A=id(1), S=id(3), T=id(4), L=id(6), M=id(7);
const service=(id,rateCents,more={})=>({id,companyId:A,name:'Service '+id,pricingMode:'fixed',rateCents,currency:'AUD',active:true,version:2,...more});
const catalogue={companyId:A,currency:'AUD',services:[service(S,1000),service(T,500)]};
const request={discountBps:1000,lines:[{id:L,serviceId:S,serviceVersion:2,durationMinutes:60,quantity:2,discountBps:1000,taxBps:1000},{id:M,serviceId:T,serviceVersion:2,durationMinutes:60,quantity:1,discountBps:0,taxBps:0}]};
const preview=(catalogueOverride=catalogue,input=request)=>previewLocalMultilineQuote(A,catalogueOverride,input);
test('local preview matches the hosted estimate totals and immutable snapshot without writes',async()=>{
 const before=structuredClone({catalogue,request});
 const p=preview();
 assert.equal(p.kind,'local-estimate-preview');
 assert.equal(p.currency,'AUD');
 assert.deepEqual([p.subtotalCents,p.taxCents,p.totalCents],[2070,162,2232]);
 const lines=request.lines.map(({serviceVersion:_,...l})=>l);
 const results=[[],[],[{id:id(2),transactionTime:new Date('2026-12-15')}],catalogue.services];
 let inserted;
 const c={async query(sql,args){if(sql.startsWith('INSERT')){inserted=args;return {rows:[{id:id(5)}]};}return {rows:results.shift()};}};
 assert.equal((await createMultilineQuote(c,A,{clientId:id(2),creationKey:'preview-test',discountBps:request.discountBps,lines})).created,true);
 assert.deepEqual([inserted[5],inserted[6],inserted[7]],[p.subtotalCents,p.taxCents,p.totalCents]);
 assert.deepEqual(JSON.parse(inserted[10]),p.multilineSnapshot);
 assert.deepEqual(preview(),p);
 assert.deepEqual({catalogue,request},before);
});
test('unknown, foreign, inactive, wrong currency or stale catalogue cannot price local estimate',()=>{
 for(const services of [[catalogue.services[0]], [catalogue.services[0],service(T,500,{companyId:id(9)})], [catalogue.services[0],service(T,500,{active:false})], [catalogue.services[0],service(T,500,{currency:'USD'})], [catalogue.services[0],service(T,500,{version:3})], [catalogue.services[0],service(T,500,{version:0})], [...catalogue.services,catalogue.services[1]]]){
   assert.throws(()=>preview({...catalogue,services}));
 }
 assert.throws(()=>preview({...catalogue,companyId:id(9)}));
 assert.throws(()=>preview({...catalogue,currency:'USD'}));
});
test('request accepts only explicit versioned line quantities and discounts without authority fields',()=>{
 for(const l of [{...request.lines[0],quantity:0},{...request.lines[0],durationMinutes:481},{...request.lines[0],rateCents:1},{...request.lines[0],serviceVersion:undefined},{...request.lines[0],taxBps:10001}]){
  assert.throws(()=>preview(catalogue,{...request,lines:[l]}));
 }
 assert.throws(()=>preview(catalogue,{...request,lines:[request.lines[0],request.lines[0]]}));
 assert.throws(()=>preview(catalogue,{...request,clientId:id(2)}));
});
test('hourly minor amounts round half-up and preview evidence is detached from input',()=>{
 const c={...catalogue,services:[service(S,1001,{pricingMode:'hourly'})]};
 const r={discountBps:0,lines:[{...request.lines[0],durationMinutes:90,quantity:1,discountBps:0,taxBps:0}]};
 const p=preview(c,r);
 assert.equal(p.totalCents,1502);
 c.services[0].rateCents=5;
 assert.equal(p.multilineSnapshot.lines[0].rateCents,1001);
 assert.equal(p.totalCents,1502);
});
