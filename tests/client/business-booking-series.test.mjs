import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeriesOperation, verifySeriesReceipt, checkedSeries, repeatCountLimit, seriesReadPath, seriesPath } from '../../client/src/lib/business-booking-series.ts';

const calendarId=7, timezone='Australia/Melbourne';
const serviceId='11111111-1111-4111-8111-111111111111', staffUserId='22222222-2222-4222-8222-222222222222';
const seriesId='33333333-3333-4333-8333-333333333333';
const from='2027-03-22T00:00:00.000Z', to='2027-03-24T00:00:00.000Z';
const start='2027-03-22T22:00:00.000Z', end='2027-03-23T00:00:00.000Z';
const selection={calendarId,serviceId,staffUserId,from,to,durationMinutes:120};
const availability={calendarId,timezone,from,to,durationMinutes:120,slots:[{start,end}]};
const contact={name:'Pat',email:'pat@example.invalid',phone:''};
const key='series-test-0001';
const make=()=>createSeriesOperation(availability,selection,timezone,start,contact,'week',4,key);
const times=['2027-03-22T22:00:00.000Z','2027-03-29T22:00:00.000Z','2027-04-05T23:00:00.000Z','2027-04-12T23:00:00.000Z'];
function receipt() {
 return {seriesId,appointments:times.map((startsAt,i)=>({id:'visit-'+i,calendarId,startsAt,endsAt:new Date(Date.parse(startsAt)+7200000).toISOString(),status:'confirmed',version:1,staffUserId,serviceId,serviceVersion:1,priceCents:10000,currency:'AUD',seriesId,seriesIndex:i+1}))};
}
test('repeat limits are bounded and operation body is immutable for identical retries',()=>{
 const operation=make();
 assert.equal(operation.path,seriesPath);
 assert.equal(operation.key,key);
 assert.equal(operation.body.repeatEvery,'week');
 assert.equal(operation.body.repeatCount,4);
 assert.ok(Object.isFrozen(operation)&&Object.isFrozen(operation.body)&&Object.isFrozen(operation.body.metadata));
 assert.equal(repeatCountLimit('four_weeks'),14);
 assert.equal(repeatCountLimit('fortnight'),26);
 assert.throws(()=>createSeriesOperation(availability,selection,timezone,start,contact,'four_weeks',15,key));
 assert.throws(()=>createSeriesOperation(availability,selection,timezone,'2027-03-23T04:00:00Z',contact,'week',2,key));
});
test('fresh series receipt verifies DST-preserved times and unique visit ids and indices',()=>{
 assert.deepEqual(verifySeriesReceipt(receipt(),make(),calendarId,timezone).appointments.map(x=>x.startsAt),times);
 assert.equal(seriesReadPath(seriesId),seriesPath+'/'+seriesId);
 assert.throws(()=>seriesReadPath('../other'));
});
test('changed, cross-series, partial or malformed receipt cannot clear retry',()=>{
 for(const mutate of [
  r=>r.appointments.pop(), r=>{r.appointments[1].calendarId=8;},
  r=>{r.appointments[1].seriesId='44444444-4444-4444-8444-444444444444';},
  r=>{r.appointments[1].seriesIndex=1;},r=>{r.appointments[0].version=2;},
  r=>{r.appointments[1].status='cancelled';},r=>{r.appointments[2].staffUserId=null;},
  r=>{r.appointments[2].priceCents=-1;},r=>{r.appointments[2].startsAt='2027-04-05T22:00:00.000Z';r.appointments[2].endsAt='2027-04-06T00:00:00.000Z';},
  r=>{r.appointments[1].id=r.appointments[0].id;},
 ]) {
  const r=receipt(); mutate(r);
  assert.throws(()=>verifySeriesReceipt(r,make(),calendarId,timezone));
 }
});
test('current read may contain changed visit state but remains company calendar and exact series scoped',()=>{
 const r=receipt(); r.appointments[1].status='cancelled'; r.appointments[1].version=2;
 assert.equal(checkedSeries(r,calendarId,seriesId),r);
 assert.throws(()=>checkedSeries(r,calendarId,'44444444-4444-4444-8444-444444444444'));
 assert.throws(()=>verifySeriesReceipt(r,make(),calendarId,timezone));
});
