import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeBookingQuoteStore,lockQuoteForTransition} from '../../server/modules/business/booking-quote-store.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const A=id(1),C=id(2),S=id(3),Q=id(4),J=id(5),V=id(6),U=id(7),B='booking-one';
const start=new Date('2026-12-20T00:00:00Z'),end=new Date('2026-12-20T01:30:00Z');
const input={clientId:C,serviceId:S,taxRateBps:1000};
const booking=(more={})=>({id:B,status:'confirmed',version:2,startsAt:start,endsAt:end,staffUserId:U,priceCents:15000,currency:'AUD',serviceId:S,serviceVersion:2,clientId:C,propertyId:null,...more});
const quote=(more={})=>({id:Q,clientId:C,propertyId:null,serviceId:S,serviceVersion:2,taxRateBps:1000,notes:null,expiresAt:null,status:'approved',workOrderId:null,bookingId:B,bookingVersion:2,bookingStartsAt:start,bookingEndsAt:end,bookingStaffUserId:U,bookingVisitId:null,currency:'AUD',subtotalCents:15000,durationMinutes:90,...more});
function db(responses){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});assert.ok(responses.length,'Unexpected SQL');return {rows:responses.shift()};}};}
function setup(overrides={}){const calls=[];const dep=(name,fn)=>async(...args)=>{calls.push([name,...args.slice(1)]);return fn(...args);};const store=makeBookingQuoteStore({createQuote:dep('quote',()=>({created:true,quote:{id:Q,serviceId:S,serviceVersion:2,subtotalCents:15000,currency:'AUD'}})),createJob:dep('job',()=>({id:J,created:true})),createVisit:dep('visit',()=>({id:V})),assignVisit:dep('assign',()=>({id:V})),changeJob:dep('schedule',()=>({status:'scheduled'})),...overrides});return {store,calls};}
test('confirmed booking creates a quote from exact server time and price and records link',async()=>{const {store,calls}=setup();const c=db([[booking()],[],[quote()]]);assert.deepEqual(await store.createQuoteForBooking(c,A,B,input),{created:true,quote:quote()});assert.match(c.calls[0].sql,/chatbot_appointments.*b\.company_id=\$1.*FOR UPDATE OF b/);assert.equal(calls[0][2].durationMinutes,90);assert.match(calls[0][2].creationKey,/^booking_[a-f0-9]{64}$/);assert.deepEqual(c.calls[2].args,[A,Q,B,2,start,end,U]);});
test('replay returns same quote without repricing',async()=>{const {store,calls}=setup();assert.deepEqual(await store.createQuoteForBooking(db([[booking()],[quote()]]),A,B,input),{created:false,quote:quote()});assert.equal(calls.length,0);});
test('wrong tenant or missing booking, cancellation and unpriced booking do not create quote',async()=>{const {store,calls}=setup();assert.equal(await store.createQuoteForBooking(db([[]]),A,B,input),null);for(const b of [booking({status:'cancelled'}),booking({priceCents:null}),booking({endsAt:new Date(start.getTime()+90001)}),booking({staffUserId:'bad'})])await assert.rejects(store.createQuoteForBooking(db([[b]]),A,B,input),/reconciliation/);assert.equal(calls.length,0);});
test('different booking version or requested service rejects replay',async()=>{const {store,calls}=setup();await assert.rejects(store.createQuoteForBooking(db([[booking({version:3})],[quote()]]),A,B,input),/reconciliation/);await assert.rejects(store.createQuoteForBooking(db([[booking()],[quote()]]),A,B,{...input,serviceId:id(8)}),/reconciliation/);assert.equal(calls.length,0);});
test('an equal-priced different service is refused before a quote is created',async()=>{
 const {store,calls}=setup();
 await assert.rejects(store.createQuoteForBooking(db([[booking()]]),A,B,{...input,serviceId:id(8)}),/reconciliation/);
 assert.equal(calls.length,0);
});
test('the same service at a different version is refused even when its price has not changed',async()=>{
 const {store}=setup({createQuote:async()=>({created:true,quote:{id:Q,serviceId:S,serviceVersion:3,subtotalCents:15000,currency:'AUD'}})});
 await assert.rejects(store.createQuoteForBooking(db([[booking()],[]]),A,B,input),/reconciliation/);
});
test('changed catalogue price or reserved-key collision throws before linking',async()=>{for(const result of [{created:true,quote:{id:Q,serviceId:S,serviceVersion:2,subtotalCents:16000,currency:'AUD'}},{created:false,quote:{id:Q,serviceId:S,serviceVersion:2,subtotalCents:15000,currency:'AUD'}}]){const {store}=setup({createQuote:async()=>result});const c=db([[booking()],[]]);await assert.rejects(store.createQuoteForBooking(c,A,B,input),/reconciliation/);assert.equal(c.calls.length,2);}});
test('approved quote creates job and one visit, same staff/time, schedules job, links visit',async()=>{const {store,calls}=setup();const c=db([[{bookingId:B}],[booking()],[quote()],[{id:Q}]]);assert.deepEqual(await store.createJobWithBookingVisit(c,A,Q,'Clean'),{id:J,created:true,visitId:V});assert.deepEqual(calls,[['job',A,Q,'Clean'],['visit',A,J,start,end],['assign',A,J,V,U],['schedule',A,J,'scheduled']]);assert.deepEqual(c.calls.at(-1).args,[A,Q,V]);});
test('repeat job handoff rechecks existing job without recreating visit after later reschedule',async()=>{let checks=0;const {store,calls}=setup({createJob:async()=>{checks++;return {id:J,created:false};}});assert.deepEqual(await store.createJobWithBookingVisit(db([[{bookingId:B}],[booking({version:3})],[quote({workOrderId:J,bookingVisitId:V})]]),A,Q,'Clean'),{id:J,created:false,visitId:V});assert.equal(checks,1);assert.equal(calls.length,0);});
test('completed booking handoff refuses inconsistent job replay without creating another visit',async()=>{
 for(const result of [null,{id:J,created:true},{id:id(8),created:false}]){
  const {store,calls}=setup({createJob:async()=>result});
  await assert.rejects(store.createJobWithBookingVisit(db([[{bookingId:B}],[booking()],[quote({workOrderId:J,bookingVisitId:V})]]),A,Q,'Clean'),/reconciliation/);
  assert.equal(calls.length,0);
 }
});
test('approval and freshness are required before converting; normal quote delegates',async()=>{const {store,calls}=setup();for(const q of [quote({status:'sent'}),quote({bookingVersion:1}),quote({workOrderId:J})])await assert.rejects(store.createJobWithBookingVisit(db([[{bookingId:B}],[booking()],[q]]),A,Q,'Clean'),/approved|reconciliation/);assert.equal(calls.length,0);assert.deepEqual(await store.createJobWithBookingVisit(db([[{bookingId:null}],[{bookingId:null}]]),A,Q,'Clean'),{id:J,created:true});assert.deepEqual(calls,[['job',A,Q,'Clean']]);});
test('staff assignment failure prevents scheduling or writing the visit link',async()=>{const {store,calls}=setup({assignVisit:async()=>null});const c=db([[{bookingId:B}],[booking()],[quote()]]);await assert.rejects(store.createJobWithBookingVisit(c,A,Q,'Clean'),/assignment failed/);assert.deepEqual(calls.map(x=>x[0]),['job','visit']);assert.equal(c.calls.length,3);});

test('unbound and wrong same-company customers cannot start a booking quote', async()=> {
 const {store,calls}=setup();
 for(const b of [booking({clientId:null}),booking({clientId:id(8)}),booking({propertyId:id(9)})]){
  await assert.rejects(store.createQuoteForBooking(db([[b]]),A,B,input),/customer.*reconciliation/);
 }
 assert.equal(calls.length,0);
});
test('customer binding is a distinct explicit step and records the authenticated operator', async()=> {
 const {store}=setup();
 const unbound=booking({clientId:null});
 const bound={clientId:C,propertyId:null,verifiedBy:U};
 const c=db([[unbound],[bound]]);
 assert.deepEqual(await store.bindBookingCustomer(c,A,B,{clientId:C,verified:true},U),{created:true,...bound});
 assert.deepEqual(c.calls[1].args,[A,B,C,null,U]);
 await assert.rejects(store.bindBookingCustomer(db([[booking()]]),A,B,{clientId:id(8),verified:true},U),/reconciliation/);
 await assert.rejects(store.bindBookingCustomer(db([]),A,B,{clientId:C,verified:false},U),/confirmed customer/);
});

test('new booking quote approvals lock booking before quote and reject stale or cancelled snapshots',async()=>{
 for(const next of ['sent','approved']){
  const status=next==='sent'?'draft':'sent';
  for(const raw of [booking({version:3}),booking({status:'cancelled'}),booking({clientId:id(8)}),null]){
   const c=db([[{bookingId:B}],raw?[raw]:[],[quote({status})]]);
   await assert.rejects(lockQuoteForTransition(c,A,Q,next),/reconciliation/);
   assert.match(c.calls[1].sql,/FOR UPDATE OF b/);
   assert.match(c.calls[2].sql,/FOR UPDATE/);
  }
  const c=db([[{bookingId:B}],[booking()],[quote({status})]]);
  assert.equal((await lockQuoteForTransition(c,A,Q,next)).id,Q);
 }
});
test('quote transition preserves ordinary quotes and historical no-op or decline paths',async()=>{
 const ordinary=quote({bookingId:null,status:'draft'});
 assert.deepEqual(await lockQuoteForTransition(db([[{bookingId:null}],[ordinary]]),A,Q,'sent'),ordinary);
 assert.equal(await lockQuoteForTransition(db([[]]),A,Q,'sent'),null);
 for(const [status,next] of [['approved','approved'],['sent','declined'],['sent','expired']]){
  const q=quote({status});
  assert.deepEqual(await lockQuoteForTransition(db([[{bookingId:B}],[booking({status:'cancelled'})],[q]]),A,Q,next),q);
 }
 await assert.rejects(lockQuoteForTransition(db([[{bookingId:null}],[quote({status:'draft'})]]),A,Q,'sent'),/reconciliation/);
});


test('ordinary conversion locks quote and refuses newly linked booking without reversing lock order',async()=>{
 const {store,calls}=setup();
 const c=db([[{bookingId:null}],[{bookingId:B}]]);
 await assert.rejects(store.createJobWithBookingVisit(c,A,Q,'Clean'),/reconciliation/);
 assert.equal(calls.length,0);
 assert.match(c.calls[1].sql,/FOR UPDATE/);
 assert.equal(await store.createJobWithBookingVisit(db([[{bookingId:null}],[]]),A,Q,'Clean'),null);
});
test('approved booked quote requires current verified customer/property before first job conversion',async()=>{
 const {store,calls}=setup();
 for(const b of [booking({clientId:null}),booking({clientId:id(8)}),booking({propertyId:id(9)})]){
  await assert.rejects(store.createJobWithBookingVisit(db([[{bookingId:B}],[b],[quote()]]),A,Q,'Clean'),/customer.*reconciliation/);
 }
 assert.equal(calls.length,0);
});

test('reissue preview refuses foreign/missing and previously converted booking',async()=>{
 const {store}=setup();
 assert.equal(await store.inspectBookingQuoteReissue(db([[]]),A,Q),null);
 const old=quote({bookingVersion:1});
 const x=await store.inspectBookingQuoteReissue(db([[{bookingId:B}],[booking()],[old],[old],[{id:Q}]]),A,Q);
 assert.equal(x.eligible,false);
});
test('reissue refuses stale expected booking version before any quote writer',async()=>{
 const {store,calls}=setup();
 const old=quote({bookingVersion:1});
 await assert.rejects(store.reissueBookingQuote(db([[{bookingId:B}],[booking()],[old],[old],[],[]]),A,Q,3),/reconciliation/);
 assert.equal(calls.length,0);
});

test('canonical desk successor replay reconciles the current row, not an immutable v1 receipt',async()=>{
 const {store,calls}=setup();const old=quote({bookingVersion:1}),successor=quote({id:id(8),bookingVersion:2,supersedesQuoteId:Q,status:'approved',workOrderId:J});
 const c=db([[{bookingId:B}],[booking({version:3})],[old],[successor],[{id:successor.id}],[successor]]);
 assert.deepEqual(await store.reissueBookingQuote(c,A,Q,2),{created:false,quote:successor});
 assert.equal(calls.length,0);assert.equal(c.calls.length,6);assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
});
