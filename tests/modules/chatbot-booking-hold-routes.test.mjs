// Real mounted Express booking adapter and canonical hold service with isolated test storage.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { createBookingRouter, BOOKING_HOLD_RATE_POLICY } from "../../server/modules/chatbot/booking-routes/router.ts";
import { createBookingRoutesService } from "../../server/modules/chatbot/booking-routes/bookings-adapter.ts";
import { createBookingService, createMemoryBookingStorage } from "../../server/modules/chatbot/bookings/index.ts";
import { createMemoryRateLimitStore, createSharedRateLimiter } from "../../server/modules/chatbot/widget/rate-limit-store.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-14T00:00:00Z");
const T1 = "2026-12-15T01:00:00.000Z", T2 = "2026-12-15T02:00:00.000Z";
const SERVICE = "aaaaaaaa-0000-4000-8000-000000000001";
const everyDay = Object.fromEntries(["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]
  .map(day=>[day,{enabled:true,start:"00:00",end:"23:59"}]));
const holdBody = {calendarId:1,staffUserId:"staff-a",startsAt:T1,endsAt:T2};
const bookingBody = {...holdBody,serviceId:SERVICE,metadata:{customer_name:"Test Customer",customer_email:"test@example.com"}};

async function harness(t, {enabled=true, limit=BOOKING_HOLD_RATE_POLICY, unavailable=false, missingOwnerGate=false}={}) {
  let now=NOW;
  const storage=createMemoryBookingStorage({
    staff:[{companyId:A,userId:"staff-a"},{companyId:B,userId:"staff-b"}],
    services:[{id:SERVICE,companyId:A,pricingMode:"fixed",rateCents:12000,currency:"AUD",durationMinutes:60,active:true}],
  });
  const service=createBookingService({storage,now:()=>new Date(now),enabled:true});
  const calendar=await service.createCalendar(A,{name:"A",timezone:"Australia/Melbourne",availability:everyDay,buffer_minutes:0});
  const another=await service.createCalendar(B,{name:"B",timezone:"Australia/Melbourne",availability:everyDay,buffer_minutes:0});
  storage.calendarIdForNumber=async(companyId,n)=>companyId===A && n===1?calendar.id:companyId===B && n===2?another.id:null;
  storage.calendarNumberOf=async(companyId,id)=>companyId===A&&id===calendar.id?1:companyId===B&&id===another.id?2:null;
  const app=express(), adapter=createBookingRoutesService({service,storage});
  app.use("/api/chatbot/bookings",createBookingRouter({
    service:adapter,
    authenticate(req,res,next) {
      const identity=req.get("x-test-identity");
      if(!identity)return res.status(401).json({error:"Authentication required"});
      req.user=identity==="B"?{id:"owner-b",role:"admin",companyId:B}:
        identity==="reader"?{id:"reader",role:"viewer",companyId:A}:
        identity==="stale-admin"?{id:"stale-admin",role:"admin",companyId:A}:
        identity==="missing-actor"?{role:"admin",companyId:A}:{id:"owner-a",role:"admin",companyId:A};
      res.locals.companyId=req.user.companyId; next();
    },
    requireRole:(...roles)=>(req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:"Forbidden"}),
    requireBookingOwnerAccess:missingOwnerGate?undefined:(req,res,next)=>["owner-a","owner-b"].includes(req.user.id)?next():res.status(403).json({error:"Current owner required"}),
    env:{ENABLE_CHATBOT_BOOKING_ROUTES:String(enabled)},
    holdRateLimiter:unavailable?undefined:createSharedRateLimiter(createMemoryRateLimitStore(),limit,()=>now),
  }));
  const server=app.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request=async(method,path,body,identity="A",key)=>{
    const headers={}; if(identity)headers["x-test-identity"]=identity;
    if(body!==undefined)headers["content-type"]="application/json";
    if(key)headers["idempotency-key"]=key;
    const r=await fetch(`http://127.0.0.1:${server.address().port}/api/chatbot/bookings${path}`,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,body:await r.json(),retry:r.headers.get("retry-after")};
  };
  return {request,storage,service,calendar,advance:ms=>{now+=ms;}};
}

test("HTTP hold acquisition blocks available slot; exact confirmation converts and repeat booking key replays",async t=>{
  const h=await harness(t);
  const reserved=await h.request("POST","/holds",holdBody);
  assert.equal(reserved.status,201,JSON.stringify(reserved.body));
  assert.deepEqual(Object.keys(reserved.body).sort(),["calendarId","endsAt","expiresAt","id","staffUserId","startsAt"].sort());
  assert.equal(reserved.body.expiresAt,new Date(NOW+600_000).toISOString());
  const availability=await h.request("GET",`/availability?${new URLSearchParams({calendar_id:"1",from:T1,to:T2,service_id:SERVICE,staff_user_id:"staff-a"})}`);
  assert.equal(availability.status,200);
  assert.equal(availability.body.slots.length,0);
  assert.equal((await h.request("POST","/bookings",bookingBody)).status,409);
  const exact={...bookingBody,holdId:reserved.body.id};
  const first=await h.request("POST","/bookings",exact,"A","booking-hold-001");
  assert.equal(first.status,201,JSON.stringify(first.body)); assert.equal(first.body.priceCents,12000);
  assert.equal((await h.request("POST","/bookings",exact,"A","booking-hold-001")).body.id,first.body.id);
  assert.equal((await h.request("POST",`/holds/${reserved.body.id}/release`,{})).status,404);
  assert.ok((await h.storage.findHold(A,reserved.body.id)).releasedAt);
});

test("holds are staff-only and company-scoped; expired/missing hides other tenants; strict wire input",async t=>{
  const h=await harness(t);
  assert.equal((await h.request("POST","/holds",holdBody,null)).status,401);
  assert.equal((await h.request("POST","/holds",holdBody,"reader")).status,403);
  assert.equal((await h.request("POST","/holds",holdBody,"missing-actor")).status,403);
  assert.equal((await h.request("POST","/holds",holdBody,"stale-admin")).status,403);
  assert.equal((await h.request("POST","/holds",{...holdBody,companyId:B})).status,400);
  assert.equal((await h.request("POST","/holds",holdBody,"B")).status,404);
  assert.equal((await h.request("POST","/holds",{...holdBody,ttlSeconds:59})).status,400);
  const hold=(await h.request("POST","/holds",{...holdBody,ttlSeconds:60})).body;
  assert.equal((await h.request("POST",`/holds/${hold.id}/release`,{},"B")).status,404);
  assert.equal((await h.request("POST",`/holds/${hold.id}/release`,{companyId:B})).status,400);
  assert.equal((await h.request("POST","/bookings",{...bookingBody,holdId:hold.id,status:"waitlisted"})).status,400);
  assert.equal((await h.request("POST","/bookings",{...bookingBody,holdId:hold.id},"missing-actor")).status,403);
  assert.equal((await h.request("POST","/bookings",{...bookingBody,holdId:hold.id},"stale-admin")).status,403);
  assert.equal((await h.request("POST",`/holds/${hold.id}/release`,{},"stale-admin")).status,403);
  h.advance(61_000);
  assert.equal((await h.request("POST","/bookings",{...bookingBody,holdId:hold.id})).status,409);
  assert.equal((await h.request("POST",`/holds/${hold.id}/release`,{})).status,404);
  assert.equal((await h.request("POST","/bookings",bookingBody)).status,201);
});

test("early release restores free slot and rate admission fails closed without shared limiter",async t=>{
  const h=await harness(t,{limit:{limit:1,windowMs:600_000}});
  const first=await h.request("POST","/holds",holdBody);
  assert.equal(first.status,201);
  const limited=await h.request("POST","/holds",holdBody);
  assert.equal(limited.status,429); assert.equal(limited.retry,"600");
  assert.deepEqual((await h.request("POST",`/holds/${first.body.id}/release`,{})).body,{released:true});
  assert.equal((await h.request("POST","/bookings",bookingBody)).status,201);
  const unavailable=await harness(t,{unavailable:true});
  assert.equal((await unavailable.request("POST","/holds",holdBody)).status,503);
  assert.equal((await unavailable.service.getAvailability(A,unavailable.calendar.id,{from:T1,to:T2,duration_minutes:60})).slots.length,1);
  const noOwner=await harness(t,{missingOwnerGate:true});
  assert.equal((await noOwner.request("POST","/holds",holdBody)).status,403);
  const off=await harness(t,{enabled:false});
  assert.equal((await off.request("POST","/holds",holdBody)).status,404);
});
