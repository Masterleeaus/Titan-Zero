import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyQuote,quotePayload,multilineQuotePayload,taxBasisPoints,quoteActions,canCreateLinkedJob,canConfirmQuoteStatus,quotePath,jobTitle,quoteMoney,quoteRetryKey,readQuoteRetry,clearQuoteRetry,executeQuoteAttempt,quoteDetailPath,checkedReissuePreview} from '../../client/src/lib/business-quote-form.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const fields={...emptyQuote(),clientId:A,serviceId:B,duration:'90',taxPercent:'10.01',notes:' Clean '};
test('explicit tax uses integer basis points and rejects missing or invalid rates',()=>{
 assert.equal(taxBasisPoints('10.01'),1001);assert.equal(taxBasisPoints('0'),0);
 for(const v of ['','-1','100.01','1e1','0.001'])assert.throws(()=>taxBasisPoints(v));
});
test('quote payload contains only validated input and a stable retry key',()=>{
 const f={...fields,companyId:B,totalCents:1,rateCents:2};
 const p=quotePayload(f,'retry_1',0);
 assert.deepEqual(p,{clientId:A,propertyId:null,serviceId:B,durationMinutes:90,taxRateBps:1001,creationKey:'retry_1',notes:'Clean',expiresAt:null});
 assert.deepEqual(quotePayload(f,'retry_1',1),p);
 for(const key of ['','booking_reserved','bad/key'])assert.throws(()=>quotePayload(f,key));
 assert.throws(()=>quotePayload({...f,propertyId:'bad'},'retry_1'));
 assert.throws(()=>quotePayload({...f,duration:'4'},'retry_1'));
});
test('expiry is converted to a fixed ISO timestamp and must be future',()=>{
 assert.equal(quotePayload({...fields,expiresAt:'2030-01-01T12:00:00Z'},'key',0).expiresAt,'2030-01-01T12:00:00.000Z');
 assert.throws(()=>quotePayload({...fields,expiresAt:'2000-01-01T12:00:00Z'},'key',Date.parse('2026-01-01')));
});
test('only server-supported lifecycle transitions are presented',()=>{
 assert.deepEqual(quoteActions({status:'draft',expiresAt:null},0),['sent']);
 assert.deepEqual(quoteActions({status:'sent',expiresAt:null},0),['approved','declined']);
 assert.deepEqual(quoteActions({status:'sent',expiresAt:'1970-01-01T00:00:01Z'},1000),['expired']);
 assert.deepEqual(quoteActions({status:'approved',expiresAt:null}),[]);
 assert.deepEqual(quoteActions({status:'draft',expiresAt:'invalid'}),[]);
 assert.equal(quotePath(A,'job'),'/api/desk/business/quotes/'+A+'/job');assert.throws(()=>quotePath('../job','job'));
 assert.equal(jobTitle(' Clean '),'Clean');assert.throws(()=>jobTitle(' '));
});
test('quote totals use the full server-supported integer range',()=>{
 assert.equal(quoteMoney(2147483647,'AUD'),'AUD 21474836.47');
 assert.equal(quoteMoney(0,'AUD'),'AUD 0.00');
 assert.equal(quoteMoney(1,null),'Amount unavailable');
 assert.equal(quoteMoney(-1,'AUD'),'Amount unavailable');
});

test('multi-line quote sends only explicit inputs, keeps retry key and rejects duplicate IDs',()=>{
 const lines=[{id:A,serviceId:B,duration:'60',quantity:'2',discountPercent:'10',taxPercent:'10.01',rateCents:1},{id:B,serviceId:B,duration:'90',quantity:'1',discountPercent:'0',taxPercent:'0'}];
 const p=multilineQuotePayload(fields,lines,'5.25','multi_1',0);
 assert.deepEqual(p,{clientId:A,propertyId:null,creationKey:'multi_1',notes:'Clean',expiresAt:null,discountBps:525,lines:[{id:A,serviceId:B,durationMinutes:60,quantity:2,discountBps:1000,taxBps:1001},{id:B,serviceId:B,durationMinutes:90,quantity:1,discountBps:0,taxBps:0}]});
 assert.deepEqual(multilineQuotePayload(fields,lines,'5.25','multi_1',1),p);
 for(const bad of [[],[lines[0],lines[0]],[{...lines[0],quantity:'0'}],[{...lines[0],taxPercent:''}]])assert.throws(()=>multilineQuotePayload(fields,bad,'5','multi_1'));
});


function memoryStorage(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
const receipt=request=>({created:false,quote:{id:B,companyId:A,clientId:request.clientId,propertyId:request.propertyId,serviceId:request.serviceId}});
test('uncertain quote survives reload, exact retry, actor denial and cross-tab stale attempt',async()=>{
 const storage=memoryStorage(),request=quotePayload(fields,'stable_retry',0);
 let sends=0;
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,false,storage,async()=>{sends++;throw Error('lost response');}),/lost response/);
 assert.deepEqual(readQuoteRetry(A,'actor-a',storage),request);
 assert.throws(()=>readQuoteRetry(A,'actor-b',storage),/another/);
 await assert.rejects(executeQuoteAttempt(A,'actor-a',quotePayload(fields,'different',0),false,storage,async()=>{sends++;}),/Another quote/);
 await assert.rejects(executeQuoteAttempt(A,'actor-a',quotePayload(fields,'different',0),true,storage,async()=>{sends++;}),/changed/);
 assert.equal(sends,1);
 const recovered=await executeQuoteAttempt(A,'actor-a',readQuoteRetry(A,'actor-a',storage),true,storage,async p=>{sends++;assert.deepEqual(p,request);return receipt(p);});
 assert.deepEqual(recovered,{id:B,warning:null});
 assert.equal(readQuoteRetry(A,'actor-a',storage),null);
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,true,storage,async()=>{sends++;}),/changed/);
 assert.equal(sends,2);
});
test('fail closed on malformed journals, storage failure and mismatched receipt',async()=>{
 const storage=memoryStorage(),request=quotePayload(fields,'key',0);
 let sends=0;
 storage.setItem(quoteRetryKey(A),'{"version":1}');
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,false,storage,async()=>{sends++;}),/another/);
 storage.removeItem(quoteRetryKey(A));
 const broken={...storage,setItem(){throw Error('quota');}};
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,false,broken,async()=>{sends++;}),/quota/);
 assert.equal(sends,0);
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,false,storage,async()=>({created:true,quote:{id:B,companyId:B}})),/receipt/);
 assert.deepEqual(readQuoteRetry(A,'actor-a',storage),request);
 assert.throws(()=>clearQuoteRetry(A,'actor-a',quotePayload(fields,'changed',0),storage),/changed/);
 clearQuoteRetry(A,'actor-a',request,storage);assert.equal(readQuoteRetry(A,'actor-a',storage),null);
});
test('expired original request remains exact on retry; successful write with cleanup failure is not reported as rejected',async()=>{
 const storage=memoryStorage(),request=quotePayload({...fields,expiresAt:'2001-01-01T00:00:00Z'},'expired-replay',0);
 const stuck={...storage,removeItem(){throw Error('blocked');}};
 const result=await executeQuoteAttempt(A,'actor-a',request,false,stuck,async p=>receipt(p));
 assert.equal(result.id,B);assert.match(result.warning,/Quote saved/);
 assert.deepEqual(readQuoteRetry(A,'actor-a',storage),request);
});

test('multiline retry restores exact line order, discounts and key',async()=>{
 const storage=memoryStorage(),request=multilineQuotePayload(fields,[{id:A,serviceId:B,duration:'60',quantity:'2',discountPercent:'10',taxPercent:'10.01'}],'5.25','multi_retry',0);
 await assert.rejects(executeQuoteAttempt(A,'actor-a',request,false,storage,async()=>{throw Error('offline');}),/offline/);
 assert.deepEqual(readQuoteRetry(A,'actor-a',storage),request);
 const result=await executeQuoteAttempt(A,'actor-a',request,true,storage,async p=>{assert.deepEqual(p,request);return receipt(p);});
 assert.deepEqual(result,{id:B,warning:null});
 assert.equal(readQuoteRetry(A,'actor-a',storage),null);
});

test('replacement preview binds the exact quote and booking version',()=>{
 const q={id:A,companyId:B,bookingId:'booking-1',bookingVersion:1};
 const p={quoteId:A,companyId:B,bookingId:'booking-1',bookingVersion:2,bookingStatus:'confirmed',startsAt:'2027-01-01T00:00:00Z',endsAt:'2027-01-01T01:00:00Z',priceCents:100,currency:'AUD',latestQuoteId:A,eligible:true};
 assert.equal(checkedReissuePreview(p,q),p);
 for(const change of [{companyId:A},{bookingVersion:1},{latestQuoteId:B},{priceCents:null},{bookingStatus:'cancelled'}])assert.throws(()=>checkedReissuePreview({...p,...change},q));
 assert.equal(quoteDetailPath(A),'/api/desk/business/quotes/'+A);
 assert.throws(()=>quoteDetailPath('../x'));
});

test('replacement UI requires a fresh reviewed snapshot and has an in-app cancel path', async () => {
  const {readFile} = await import('node:fs/promises');
  const page = await readFile(new URL('../../client/src/pages/BusinessQuotesPage.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /window\.confirm\("Create a new draft/);
  assert.match(page, /onClick=\{\(\)=>setReissueReview\(preview\.data\)\}/);
  assert.match(page, /JSON\.stringify\(preview\.data\)===JSON\.stringify\(reissueReview\)/);
  assert.match(page, /if\(busy\|\|!reissueCurrent\)return;\s*perform\(\{kind:"reissue",id:quote\.id,version:reissueReview\.bookingVersion\}\)/);
  assert.match(page, /setReissueReview\(null\)\}>Cancel<\/Button>/);
});


test('quote job and status actions respect current review at event time',()=>{
 const q={status:'approved',workOrderId:null,currency:'AUD'};
 assert.equal(canCreateLinkedJob(q,false,false),true);
 assert.equal(canCreateLinkedJob(q,false,true),false);
 assert.equal(canCreateLinkedJob(q,true,false),false);
 for(const invalid of [{...q,currency:null},{...q,workOrderId:A},{...q,status:'sent'}])assert.equal(canCreateLinkedJob(invalid,false,false),false);
 const draft={status:'draft',expiresAt:null},sent={status:'sent',expiresAt:'1970-01-01T00:00:01Z'};
 assert.equal(canConfirmQuoteStatus(draft,'sent',false,false,0),true);
 assert.equal(canConfirmQuoteStatus(draft,'sent',false,true,0),false);
 assert.equal(canConfirmQuoteStatus(sent,'approved',false,false,999),true);
 assert.equal(canConfirmQuoteStatus(sent,'approved',false,false,1000),false);
 assert.equal(canConfirmQuoteStatus(sent,'approved',false,true,999),false);
 assert.equal(canConfirmQuoteStatus(sent,'declined',false,true,999),true);
 assert.equal(canConfirmQuoteStatus(sent,'expired',false,true,1000),true);
 assert.equal(canConfirmQuoteStatus(sent,'expired',true,false,1000),false);
});

test('quote owner context resolves only the selected current property, not the first address', async()=>{
 const {checkedQuoteOwnerContext,quoteOwnerReviewMatches,canCreateLinkedJob,canConfirmQuoteStatus}=await import('../../client/src/lib/business-quote-form.ts');
 const P='33333333-3333-4333-8333-333333333333',Q='44444444-4444-4444-8444-444444444444';
 const scope={companyId:A,clientId:B,propertyId:Q};
 const customer={id:B,companyId:A,name:'Synthetic Customer',properties:[{id:P,companyId:A,clientId:B,address:'First address'},{id:Q,companyId:A,clientId:B,address:'Second address',name:'Second site',city:'Melbourne',state:'VIC',zip:'3000'}]};
 assert.deepEqual(checkedQuoteOwnerContext(scope,customer),{customerName:'Synthetic Customer',property:{id:Q,address:'Second address',name:'Second site',locality:'Melbourne VIC 3000'}});
 assert.equal(checkedQuoteOwnerContext({...scope,propertyId:null},customer).property,null);
 const reviewed=JSON.stringify(checkedQuoteOwnerContext(scope,customer));
 assert.equal(quoteOwnerReviewMatches(reviewed,checkedQuoteOwnerContext(scope,customer)),true);
 assert.equal(quoteOwnerReviewMatches(reviewed,checkedQuoteOwnerContext(scope,{...customer,properties:[customer.properties[0],{...customer.properties[1],address:'Changed address'}]})),false);
 assert.equal(quoteOwnerReviewMatches(reviewed,null),false);
 assert.throws(()=>checkedQuoteOwnerContext(scope,{...customer,properties:[customer.properties[0]]}),/could not be verified/);
 assert.throws(()=>checkedQuoteOwnerContext(scope,{...customer,companyId:B}));
 assert.throws(()=>checkedQuoteOwnerContext(scope,{...customer,properties:[{...customer.properties[1],clientId:A}]}));
 assert.throws(()=>checkedQuoteOwnerContext(scope,{...customer,properties:[{...customer.properties[1],companyId:B}]}));
 assert.throws(()=>checkedQuoteOwnerContext(scope,{...customer,properties:[customer.properties[1],customer.properties[1]]}));
 assert.equal(canConfirmQuoteStatus({status:'sent',expiresAt:null},'approved',false,true),false);
 assert.equal(canCreateLinkedJob({status:'approved',workOrderId:null,currency:'AUD'},false,true),false);
 assert.equal(canConfirmQuoteStatus({status:'sent',expiresAt:null},'declined',false,true),true);
});
test('job creation and replay must match the exact current approved quote link',async()=>{
 const {checkedQuoteJobReceipt}=await import('../../client/src/lib/business-quote-form.ts');
 const J='33333333-3333-4333-8333-333333333333',scope={id:B,companyId:A};
 const current={...scope,status:'approved',workOrderId:J};
 for(const created of [true,false])assert.deepEqual(checkedQuoteJobReceipt({id:J,created},current,scope),{id:J,created});
 for(const invalid of [{...current,id:A},{...current,companyId:B},{...current,workOrderId:null},{...current,workOrderId:A},{...current,status:'sent'}])assert.throws(()=>checkedQuoteJobReceipt({id:J,created:false},invalid,scope),/receipt/);
 assert.throws(()=>checkedQuoteJobReceipt({id:J},current,scope));
 assert.throws(()=>checkedQuoteJobReceipt({id:'not-a-job',created:true},current,scope));
});
