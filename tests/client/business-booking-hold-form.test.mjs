import test from "node:test";
import assert from "node:assert/strict";
import { range, holdRequest, verifyHoldReceipt, releaseHoldPath, createHeldOperation, bookingHoldsPath } from "../../client/src/lib/business-booking-form.ts";
const serviceId="11111111-1111-4111-8111-111111111111",staffUserId="22222222-2222-4222-8222-222222222222";
const id="33333333-3333-4333-8333-333333333333", timezone="Australia/Melbourne";
const selection={calendarId:7,serviceId,staffUserId,...range("2027-01-10","2027-01-11"),durationMinutes:60};
const start="2027-01-10T00:00:00.000Z",end="2027-01-10T01:00:00.000Z";
const availability={calendarId:7,timezone,durationMinutes:60,from:selection.from,to:selection.to,slots:[{start,end}]};
const now=Date.parse("2027-01-09T00:00:00Z"),expiry=new Date(now+600_000).toISOString();
const contact={name:" Synthetic ",email:"synthetic@example.test",phone:""};
test("temporary reservation sends only exact time and staff selection, and checks opaque response",()=>{
 const requested=holdRequest(availability,selection,timezone,start);
 assert.deepEqual(requested,{calendarId:7,staffUserId,startsAt:start,endsAt:end});
 const raw={...requested,id,expiresAt:expiry};
 const receipt=verifyHoldReceipt(raw,requested,now);
 assert.deepEqual(receipt,raw);assert.ok(Object.isFrozen(receipt));
 assert.equal(releaseHoldPath(receipt.id),`${bookingHoldsPath}/${id}/release`);
 for(const patch of [{id:"../foo"},{calendarId:8},{staffUserId:serviceId},{startsAt:end},{expiresAt:new Date(now).toISOString()},{expiresAt:new Date(now+60*60_000).toISOString()}])
  assert.throws(()=>verifyHoldReceipt({...raw,...patch},requested,now));
 assert.throws(()=>holdRequest(availability,selection,timezone,end));
 assert.throws(()=>releaseHoldPath("../admin"));
});
test("held confirmation sends immutable exact hold and replay key with customer details only on confirmation",()=>{
 const checked=verifyHoldReceipt({...holdRequest(availability,selection,timezone,start),id,expiresAt:expiry},holdRequest(availability,selection,timezone,start),now);
 const op=createHeldOperation(checked,selection,contact,"retry-001",now);
 assert.equal(op.path,"/api/chatbot/bookings/bookings");assert.equal(op.key,"retry-001");
 assert.deepEqual(op.body,{calendarId:7,serviceId,staffUserId,startsAt:start,endsAt:end,holdId:id,status:"confirmed",metadata:{customer_name:"Synthetic",customer_email:"synthetic@example.test"}});
 assert.ok(Object.isFrozen(op)&&Object.isFrozen(op.body)&&Object.isFrozen(op.body.metadata));
 assert.throws(()=>createHeldOperation(checked,{...selection,staffUserId:serviceId},contact,"retry-001",now));
 assert.throws(()=>createHeldOperation(checked,{...selection,durationMinutes:30},contact,"retry-001",now));
 assert.throws(()=>createHeldOperation(checked,selection,contact,"retry-001",now+600_001));
});
