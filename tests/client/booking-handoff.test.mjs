import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {bookingHandoffPath,checkedBookingHandoff,currentHandoff,bindingRequest,checkedBindingReceipt,canDraftBookingQuote,bookingQuoteRequest,checkedBookingQuoteReceipt} from "../../client/src/lib/booking-handoff.ts";
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const co=id(1),bookingId=id(2),clientId=id(3),propertyId=id(4),serviceId=id(5),staffUserId=id(6);
const view={companyId:co,bookingId,status:"confirmed",version:2,startsAt:"2027-01-02T00:00:00.000Z",endsAt:"2027-01-02T01:30:00.000Z",staffUserId,serviceId,serviceVersion:4,priceCents:15000,currency:"AUD",contact:{name:"Synthetic visitor",email:"visitor@example.test",phone:null},binding:null,latestQuote:null};
const booking={...view,id:bookingId,calendarId:1};
const linked={...view,binding:{clientId,propertyId,verifiedBy:"owner"}};
test("handoff validates exact scope and all booking snapshot fields",()=>{
 assert.equal(bookingHandoffPath(bookingId,"handoff"),`/api/desk/business/bookings/${bookingId}/handoff`);
 assert.throws(()=>bookingHandoffPath("foreign/id","handoff"));
 assert.ok(currentHandoff(checkedBookingHandoff(view,co,bookingId),booking));
 for(const patch of [{version:3},{status:"cancelled"},{priceCents:100},{serviceId:id(9)},{staffUserId:null},{startsAt:"2027-01-02T00:01:00Z"}])assert.equal(currentHandoff({...view,...patch},booking),false);
 for(const bad of [{...view,companyId:id(9)},{...view,bookingId:id(9)},{...view,endsAt:view.startsAt},{...linked,latestQuote:{id:id(8),bookingVersion:3,status:"draft",clientId,propertyId,workOrderId:null}}])assert.throws(()=>checkedBookingHandoff(bad,co,bookingId));
});
test("binding requires deliberate verification and exact version; a false success is not confirmation",()=>{
 assert.throws(()=>bindingRequest(view,clientId,propertyId,false));
 assert.throws(()=>bindingRequest(linked,clientId,propertyId,true));
 assert.throws(()=>bindingRequest({...view,status:"cancelled"},clientId,null,true));
 const input=bindingRequest(view,clientId,propertyId,true);
 assert.deepEqual(input,{clientId,propertyId,verified:true,expectedVersion:2});
 const receipt={created:true,companyId:co,bookingId,bookingVersion:2,clientId,propertyId,verifiedBy:"owner"};
 assert.ok(checkedBindingReceipt(receipt,view,input,"owner"));
 for(const patch of [{companyId:id(9)},{bookingId:id(9)},{bookingVersion:1},{clientId:id(9)},{propertyId:null},{verifiedBy:"other"}])assert.throws(()=>checkedBindingReceipt({...receipt,...patch},view,input,"owner"));
 assert.ok(checkedBindingReceipt({...receipt,created:false,verifiedBy:"other-owner"},view,input,"owner"));
});
test("quote is only a current linked draft; exact tax, service, time, price and evidence must match",()=>{
 assert.equal(canDraftBookingQuote(view),false);
 assert.equal(canDraftBookingQuote({...linked,priceCents:null}),false);
 assert.throws(()=>bookingQuoteRequest(linked,"",""));
 const input=bookingQuoteRequest(linked,"10"," quote notes ");
 assert.deepEqual(input,{clientId,propertyId,serviceId,expectedVersion:2,taxRateBps:1000,notes:"quote notes",expiresAt:null});
 const quote={id:id(7),companyId:co,bookingId,bookingVersion:2,clientId,propertyId,serviceId,serviceVersion:4,bookingStartsAt:view.startsAt,bookingEndsAt:view.endsAt,bookingStaffUserId:staffUserId,durationMinutes:90,status:"draft",currency:"AUD",subtotalCents:15000,taxCents:1500,totalCents:16500,taxRateBps:1000,notes:input.notes,expiresAt:null,workOrderId:null};
 assert.ok(checkedBookingQuoteReceipt({created:true,quote},linked,input));
 for(const patch of [{companyId:id(8)},{bookingId:id(8)},{bookingVersion:3},{clientId:id(8)},{propertyId:null},{serviceVersion:3},{bookingStaffUserId:null},{bookingStartsAt:"2027-01-02T00:01:00Z"},{durationMinutes:91},{currency:"USD"},{taxCents:1499},{totalCents:1},{notes:"changed"},{status:"sent"},{workOrderId:id(8)}])assert.throws(()=>checkedBookingQuoteReceipt({created:true,quote:{...quote,...patch}},linked,input));
 assert.ok(checkedBookingQuoteReceipt({created:false,quote:{...quote,status:"sent"}},linked,input));
 assert.equal(canDraftBookingQuote({...linked,latestQuote:{id:id(7),bookingVersion:2,status:"draft",clientId,propertyId,workOrderId:null}}),false);
});
test("the existing booking row mounts the owner-only handoff without replacing booking/calendar controls",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessBookingsPage.tsx",import.meta.url),"utf8");
 assert.match(page,/row.status==="confirmed"&&<BookingHandoff scope=\{\{companyId,actorId\}\} booking=\{row\}/);
 assert.match(page,/CalendarBookingSettings/);assert.match(page,/StaffBookingSettings/);
});
test("connected reference entry requires explicit consent and does not embed customer data in a URL",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessBookingsPage.tsx",import.meta.url),"utf8");
 const component=readFileSync(new URL("../../client/src/components/business/BookingReferenceHandoff.tsx",import.meta.url),"utf8");
 assert.match(page,/BookingReferenceHandoff companyId=\{companyId\} actorId=\{actorId\}/);
 assert.match(component,/z\.string\(\)\.uuid\(\)/);
 assert.match(component,/!reviewed \|\| !valid\.success/);
 assert.match(component,/bookingHandoffPath\(reference, "handoff"\)/);
 assert.match(component,/checkedBookingHandoff\(\(await response\.json\(\)\)\.data, companyId, reference\)/);
 assert.doesNotMatch(component,/window\.location|localStorage|sessionStorage|https:\/\//);
});
