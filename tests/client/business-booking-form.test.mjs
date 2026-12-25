import test from 'node:test';
import assert from 'node:assert/strict';
import {range,utcDay,availabilityPath,listPath,checkedAvailability,calendarRows,bookingRows,createOperation,moveOperation,cancelOperation,bookingPath,canDiscardBookingRetry,verifyBookingReceipt,reviewedSelectionMatches,holdRequest} from '../../client/src/lib/business-booking-form.ts';
const service='11111111-1111-4111-8111-111111111111', staff='22222222-2222-4222-8222-222222222222';
const zone='Australia/Melbourne';
const s={calendarId:7,serviceId:service,staffUserId:staff,...range('2027-01-10','2027-01-11'),durationMinutes:60};
const start='2027-01-10T00:00:00.000Z',end='2027-01-10T01:00:00.000Z';
const a={calendarId:7,timezone:zone,durationMinutes:60,from:s.from,to:s.to,slots:[{start,end}]};
const b={id:'booking-1',calendarId:7,serviceId:service,staffUserId:staff,startsAt:start,endsAt:end,version:2,status:'confirmed'};
test('UTC ranges are exact, bounded and reject rollover dates',()=>{
 assert.equal(utcDay('2027-01-10'),start);
 for(const v of ['2027-02-30','2027-1-01','bad']) assert.throws(()=>utcDay(v));
 assert.throws(()=>range('2027-01-10','2027-01-10'));
 assert.throws(()=>range('2027-01-01','2027-03-01'));
});
test('canonical mounted paths encode the bounded query without a tenant field',()=>{
 const url=new URL(availabilityPath(s),'https://example.test');
 assert.equal(url.pathname,'/api/chatbot/bookings/availability');
 assert.equal(url.searchParams.get('staff_user_id'),staff);
 assert.equal(url.searchParams.get('duration_minutes'),'60');
 assert.equal(url.searchParams.has('companyId'),false);
 assert.equal(new URL(listPath(7,'2027-01-10','2027-01-11',100),'https://example.test').searchParams.get('offset'),'100');
 assert.throws(()=>availabilityPath({...s,staffUserId:'bad'}));
 assert.throws(()=>bookingPath('../admin'));
});
test('reject mismatched, malformed, duplicate or out-of-range availability',()=>{
 assert.equal(checkedAvailability(a,s,zone),a);
 for(const v of [{...a,calendarId:8},{...a,timezone:'UTC'},{...a,slots:[{start,end:start}]},{...a,slots:[{start,end},{start,end}]},{...a,from:'2027-01-09T00:00:00Z'}]) assert.throws(()=>checkedAvailability(v,s,zone));
 assert.throws(()=>calendarRows([{id:7,name:'Test',timezone:'invalid'}]));
 assert.throws(()=>bookingRows([{...b,calendarId:8}],7));
});
test('create only from current server slots and sends no client price or company',()=>{
 const op=createOperation(a,s,zone,start,{name:' Jane ',email:'j@example.test',phone:''},'retry-1');
 assert.deepEqual(op,{method:'POST',path:'/api/chatbot/bookings/bookings',key:'retry-1',body:{calendarId:7,serviceId:service,staffUserId:staff,startsAt:start,endsAt:end,status:'confirmed',metadata:{customer_name:'Jane',customer_email:'j@example.test'}}});
 assert.ok(Object.isFrozen(op)&&Object.isFrozen(op.body)&&Object.isFrozen(op.body.metadata));
 assert.throws(()=>createOperation(a,s,zone,end,{name:'Jane',email:'j@example.test',phone:''},'retry-1'));
 assert.throws(()=>createOperation(a,s,zone,start,{name:'Jane',email:'',phone:''},'retry-1'));
});
test('move and cancel keep exact version and immutable retry key',()=>{
 assert.deepEqual(moveOperation(b,a,{...s,moveBookingId:b.id},zone,start,'move-1'),{method:'PATCH',path:'/api/chatbot/bookings/bookings/booking-1',key:'move-1',body:{startsAt:start,endsAt:end,expectedVersion:2}});
 assert.deepEqual(cancelOperation(b,' customer requested ','cancel-1'),{method:'POST',path:'/api/chatbot/bookings/bookings/booking-1/cancel',key:'cancel-1',body:{expectedVersion:2,reason:'customer requested'}});
 assert.throws(()=>moveOperation({...b,staffUserId:'other'},a,{...s,moveBookingId:b.id},zone,start,'move-1'));
 assert.throws(()=>cancelOperation({...b,status:'cancelled'},'','cancel-1'));
});

test('only the exact reviewed retry can be discarded after a successful refresh',()=>{
 const op=cancelOperation(b,'','cancel-1');
 const other=cancelOperation(b,'','cancel-2');
 assert.equal(canDiscardBookingRetry(op,op,false,true),true);
 for(const [pending,reviewed,busy,fresh] of [[null,null,false,true],[op,null,false,true],[op,other,false,true],[op,{...op},false,true],[op,op,true,true],[op,op,false,false]]) {
  assert.equal(canDiscardBookingRetry(pending,reviewed,busy,fresh),false);
 }
});

test('first booking verifies the canonical response against the original selected service, staff, time and price snapshot',()=>{
 const op=createOperation(a,s,zone,start,{name:'Jane',email:'j@example.test',phone:''},'receipt-1');
 const receipt={...b,version:1,serviceVersion:3,priceCents:8500,currency:'AUD'};
 assert.equal(verifyBookingReceipt(receipt,op,7),receipt);
 assert.equal(verifyBookingReceipt({...receipt,startsAt:'2027-01-10T00:00:00Z',endsAt:'2027-01-10T01:00:00Z'},op,7).id,receipt.id);
 for(const patch of [{calendarId:8},{version:2},{serviceId:staff},{staffUserId:service},{startsAt:'2027-01-10T00:30:00Z'},{endsAt:'2027-01-10T02:00:00Z'},{status:'cancelled'},{priceCents:null},{priceCents:-1},{serviceVersion:null},{currency:null}])assert.throws(()=>verifyBookingReceipt({...receipt,...patch},op,7));
});
test('move and cancel receipts bind target and exact next version; later ledger replay remains uncertain',()=>{
 const move=moveOperation(b,a,{...s,moveBookingId:b.id},zone,start,'move-2'),cancel=cancelOperation(b,'','cancel-3');
 assert.equal(verifyBookingReceipt({...b,version:3},move,7).id,b.id);
 assert.equal(verifyBookingReceipt({...b,version:3,status:'cancelled'},cancel,7).id,b.id);
 for(const op of [move,cancel]){
  const row={...b,version:3,status:op===move?'confirmed':'cancelled'};
  for(const patch of [{id:'different'},{version:2},{version:4},{calendarId:8}])assert.throws(()=>verifyBookingReceipt({...row,...patch},op,7));
 }
 assert.throws(()=>verifyBookingReceipt({...b,version:3,endsAt:'2027-01-10T02:00:00Z'},move,7));
 assert.throws(()=>verifyBookingReceipt({...b,version:3},cancel,7));
});

test('new and held availability require the reviewed same-ID service version and duration; moves preserve original length',()=>{
 const old={id:service,version:2,durationMinutes:60,active:true};const next={...old,version:3,durationMinutes:90};const reviewed={...s,serviceVersion:2};
 assert.equal(reviewedSelectionMatches(reviewed,old,null),true);
 assert.equal(reviewedSelectionMatches(reviewed,next,null),false);
 assert.equal(reviewedSelectionMatches(reviewed,{...old,version:3},null),false);
 assert.equal(reviewedSelectionMatches(reviewed,{...old,durationMinutes:90},null),false);
 assert.equal(reviewedSelectionMatches(reviewed,{...old,active:false},null),false);
 assert.equal(reviewedSelectionMatches(reviewed,undefined,null),false);
 assert.equal(reviewedSelectionMatches({...reviewed,serviceVersion:null},old,null),false);
 assert.equal(reviewedSelectionMatches({...reviewed,serviceVersion:3,durationMinutes:90},next,null),true);
 assert.equal(reviewedSelectionMatches({...reviewed,serviceVersion:null,moveBookingId:b.id},next,b),true);
 assert.equal(reviewedSelectionMatches({...reviewed,serviceVersion:null,moveBookingId:b.id,durationMinutes:90},next,b),false);
 assert.equal(reviewedSelectionMatches(reviewed,next,b),false);
 assert.equal(new URL(availabilityPath(reviewed),'https://example.test').searchParams.has('serviceVersion'),false);
 assert.equal(createOperation(a,reviewed,zone,start,{name:'Synthetic',email:'s@example.test',phone:''},'review-1').body.serviceVersion,undefined);
});

test('connected unassigned move keeps original fixed duration and exact target; no new booking/hold authority',()=>{
 const unassigned={...b,staffUserId:null,version:1};
 const move={...s,staffUserId:null,moveBookingId:b.id,serviceVersion:null};
 const serviceNow={id:service,version:3,durationMinutes:90,active:true};
 const url=new URL(availabilityPath(move),'https://example.test');
 assert.equal(url.searchParams.has('staff_user_id'),false);
 assert.equal(url.searchParams.has('service_id'),false);
 assert.equal(url.searchParams.get('duration_minutes'),'60');
 assert.equal(reviewedSelectionMatches(move,serviceNow,unassigned),true);
 assert.equal(reviewedSelectionMatches(move,serviceNow,null),false);
 const op=moveOperation(unassigned,a,move,zone,start,'same-key');
 assert.deepEqual(op,{method:'PATCH',path:'/api/chatbot/bookings/bookings/booking-1',body:{startsAt:start,endsAt:end,expectedVersion:1},key:'same-key'});
 assert.equal(verifyBookingReceipt({...unassigned,version:2},op,7).id,b.id);
 const assigned={...move,staffUserId:staff};
 assert.equal(new URL(availabilityPath(assigned),'https://example.test').searchParams.get('staff_user_id'),staff);
 assert.throws(()=>moveOperation(unassigned,a,{...move,moveBookingId:'different'},zone,start,'same-key'));
 assert.throws(()=>moveOperation(unassigned,a,assigned,zone,start,'same-key'));
 for(const selection of [move,assigned]){
   assert.throws(()=>createOperation(a,selection,zone,start,{name:'Synthetic',email:'s@example.test',phone:''},'key'));
   assert.throws(()=>holdRequest(a,selection,zone,start));
 }
 assert.throws(()=>availabilityPath({...move,moveBookingId:undefined}));
 assert.equal(new URL(availabilityPath(s),'https://example.test').searchParams.get('service_id'),service);
});
