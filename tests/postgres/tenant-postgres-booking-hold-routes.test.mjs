// Real PostgreSQL hold lifetime, cross-process capacity and mounted staff HTTP proof.
// Isolated scratch DB; never run outside the explicitly disposable tenant fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { createScratchDatabase, enabled, readMigration } from "./support/tenancy-migration-chain.mjs";
import { prepareTenantPostgres } from "../../scripts/tenant-postgres-prepare.mjs";
import { customerAccess } from "../../server/routes/core/customer-access.ts";
import { insertUsers } from "./tenant-postgres-support.mjs";
import { createTenantAvailabilityBinding } from "../../server/workforce/tools/tenant-availability-binding.ts";
import { canonicalAvailabilityDefinition } from "../../server/workforce/tools/canonical-availability-read.ts";
import { createBookingService } from "../../server/modules/chatbot/bookings/booking-service.ts";
import { createDrizzleBookingStorage } from "../../server/modules/chatbot/bookings/drizzle-booking-storage.ts";
import { MAX_COMPANY_LIVE_HOLDS } from "../../server/modules/chatbot/bookings/booking-storage.ts";
import { createBookingRoutesService } from "../../server/modules/chatbot/booking-routes/bookings-adapter.ts";
import { createBookingRouter, BOOKING_HOLD_RATE_POLICY } from "../../server/modules/chatbot/booking-routes/router.ts";
import { createMemoryRateLimitStore, createSharedRateLimiter } from "../../server/modules/chatbot/widget/rate-limit-store.ts";

const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const START=Date.parse("2026-12-14T00:00:00Z");
const T1="2026-12-15T01:00:00.000Z",T2="2026-12-15T02:00:00.000Z";
const everyDay=Object.fromEntries(["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]
  .map(day=>[day,{enabled:true,start:"00:00",end:"23:59"}]));

test("held slot capacity and expiry are checked under database locks; mounted route consumes exactly one hold",{skip:!enabled},async()=>{
  const scratch=await createScratchDatabase();
  const pool=new pg.Pool({connectionString:scratch.url,max:6});
  let server, blocker, pending;
  try {
    await prepareTenantPostgres(scratch.url);
    await pool.query(readMigration("0041_company_invitations"));
    await pool.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B') ON CONFLICT DO NOTHING",[A,B]);
    await insertUsers(pool,[{id:"synthetic-A"},{id:"synthetic-B"},{id:"synthetic-member"},{id:"synthetic-revoked"}]);
    await pool.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ('synthetic-A',$1,'owner'),('synthetic-B',$2,'admin'),('synthetic-member',$1,'member')",[A,B]);
    let clock=START;
    const now=()=>new Date(clock);
    const storage=createDrizzleBookingStorage({db:drizzle(pool),now});
    const service=createBookingService({storage,now,enabled:true,bridgeEvent:()=>{}});
    const calendar=await service.createCalendar(A,{name:"A",timezone:"Australia/Melbourne",availability:everyDay,buffer_minutes:0});
    const other=await service.createCalendar(B,{name:"B",timezone:"Australia/Melbourne",availability:everyDay,buffer_minutes:0});
    const number=await storage.calendarNumberOf(A,calendar.id);
    const holdBody={calendar_id:calendar.id,starts_at:T1,ends_at:T2,ttl_seconds:60};
    const createBody={calendar_id:calendar.id,customer_name:"Synthetic",customer_email:"synthetic@example.test",starts_at:T1,ends_at:T2};
    blocker=await pool.connect();
    const pid=(await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const waitForBlock=async()=>{
      for(let i=0;i<100;i++){
        const {rows}=await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked",[pid]);
        if(rows[0].blocked)return;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.fail("Expected worker to wait for the database lock");
    };
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM chatbot_booking_calendars WHERE id=$1 FOR UPDATE",[calendar.id]);
    pending=service.holdSlot(A,holdBody);
    await waitForBlock();
    clock+=30_000;
    await blocker.query("COMMIT");
    const held=await pending; pending=undefined;
    assert.equal(held.createdAt.getTime(),clock);
    assert.equal(held.expiresAt.getTime(),clock+60_000);

    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM chatbot_booking_calendars WHERE id=$1 FOR UPDATE",[calendar.id]);
    pending=service.book(A,{...createBody,hold_id:held.id}).then(value=>({value}),error=>({error}));
    await waitForBlock();
    clock+=61_000;
    await blocker.query("COMMIT");
    const expired=await pending; pending=undefined;
    assert.equal(expired.error?.status,409);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1",[A])).rows[0].n,0);
    assert.equal((await storage.findHold(A,held.id)).releasedAt,null);

    // A release arriving while a row is locked must not report success if the hold expires before lock acquisition.
    const waitingRelease=await service.holdSlot(A,holdBody);
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM chatbot_booking_holds WHERE id=$1 FOR UPDATE",[waitingRelease.id]);
    pending=service.releaseHold(A,waitingRelease.id);
    await waitForBlock();
    clock+=61_000;
    await blocker.query("COMMIT");
    assert.equal(await pending,false,"expiry during release lock wait is not a release");
    pending=undefined;
    assert.equal((await storage.findHold(A,waitingRelease.id)).releasedAt,null);
    const liveRelease=await service.holdSlot(A,holdBody);
    assert.equal(await service.releaseHold(B,liveRelease.id),false);
    assert.equal(await service.releaseHold(A,liveRelease.id),true);
    assert.equal((await storage.findHold(A,liveRelease.id)).releasedAt.getTime(),clock);
    assert.equal(await service.releaseHold(A,liveRelease.id),false);

    // Calendar hours can change after the service precheck but before the calendar row is acquired.
    await blocker.query("BEGIN");
    await blocker.query("UPDATE chatbot_booking_calendars SET availability='{}'::jsonb,version=version+1 WHERE id=$1",[calendar.id]);
    pending=service.holdSlot(A,holdBody).then(value=>({value}),error=>({error}));
    await waitForBlock();await blocker.query("COMMIT");
    const closedCalendar=await pending;pending=undefined;
    assert.equal(closedCalendar.error?.status,409);
    await pool.query("UPDATE chatbot_booking_calendars SET availability=$2::jsonb,version=version+1 WHERE id=$1",[calendar.id,JSON.stringify(everyDay)]);

    // Current minimum notice is re-evaluated; an existing hold is not consumed on refusal.
    const noticeHold=await service.holdSlot(A,holdBody);
    await blocker.query("BEGIN");
    await blocker.query("UPDATE chatbot_booking_calendars SET min_notice_minutes=3000,version=version+1 WHERE id=$1",[calendar.id]);
    pending=service.book(A,{...createBody,hold_id:noticeHold.id}).then(value=>({value}),error=>({error}));
    await waitForBlock();await blocker.query("COMMIT");
    const noticeRefusal=await pending;pending=undefined;
    assert.equal(noticeRefusal.error?.status,409);
    assert.equal((await storage.findHold(A,noticeHold.id)).releasedAt,null);
    await pool.query("UPDATE chatbot_booking_calendars SET min_notice_minutes=0,version=version+1 WHERE id=$1",[calendar.id]);
    await service.releaseHold(A,noticeHold.id);

    // Staff-hours updates serialize on the same staff lock. A conversion queued
    // on its calendar sees the hours that committed before it acquired staff.
    const staff="synthetic-member", staffHold=await service.holdSlot(A,{...holdBody,staff_user_id:staff});
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM chatbot_booking_calendars WHERE id=$1 FOR UPDATE",[calendar.id]);
    pending=service.book(A,{...createBody,hold_id:staffHold.id,staff_user_id:staff}).then(value=>({value}),error=>({error}));
    await waitForBlock();
    await service.setStaffHours(A,staff,{timezone:"Australia/Melbourne",availability:{tuesday:{enabled:true,start:"13:00",end:"17:00"}}});
    await blocker.query("COMMIT");
    const staffRefusal=await pending;pending=undefined;
    assert.equal(staffRefusal.error?.status,409);
    assert.equal((await storage.findHold(A,staffHold.id)).releasedAt,null);
    await service.releaseHold(A,staffHold.id);
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`chatbot_booking_staff:${A}:${staff}`]);
    pending=service.clearStaffHours(A,staff);
    await waitForBlock();await blocker.query("COMMIT");
    assert.equal(await pending,true);pending=undefined;

    // A hold can remain live after its scheduled start. A queued conversion
    // cannot create a booking that is already in the past.
    const savedClock=clock;clock=Date.parse(T1)-30_000;
    const late=await service.holdSlot(A,{...holdBody,ttl_seconds:60});
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM chatbot_booking_calendars WHERE id=$1 FOR UPDATE",[calendar.id]);
    pending=service.book(A,{...createBody,hold_id:late.id}).then(value=>({value}),error=>({error}));
    await waitForBlock();clock+=31_000;await blocker.query("COMMIT");
    const lateRefusal=await pending;pending=undefined;
    assert.equal(lateRefusal.error?.status,409);
    assert.equal((await storage.findHold(A,late.id)).releasedAt,null);
    await service.releaseHold(A,late.id);clock=savedClock;
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1",[A])).rows[0].n,0);

    // Seed the per-company maximum with unrelated reservations using the real schema; other tenants stay independent.
    await pool.query(`INSERT INTO chatbot_booking_holds(company_id,calendar_id,starts_at,ends_at,created_at,expires_at)
      SELECT $1,$2,'2026-12-16T00:00:00Z','2026-12-16T01:00:00Z',$3,$4 FROM generate_series(1,$5)`,
      [A,calendar.id,now(),new Date(clock+600_000),MAX_COMPANY_LIVE_HOLDS]);
    await assert.rejects(service.holdSlot(A,holdBody),e=>e.status===429);
    const independentlyHeld=await service.holdSlot(B,{...holdBody,calendar_id:other.id});
    assert.ok(independentlyHeld.id);
    await pool.query("DELETE FROM chatbot_booking_holds WHERE company_id=$1 AND expires_at>$2",[A,now()]);

    // Same adapter/router paths as the production authenticated staff mount; auth is a local test identity only.
    const app=express();
    app.use("/api/chatbot/bookings",createBookingRouter({
      service:createBookingRoutesService({service,storage}),
      authenticate(req,res,next){
        const x=req.get("x-test-company");
        if(!["A","B","member","revoked"].includes(x))return res.status(401).json({error:"Authentication required"});
        req.user={id:`synthetic-${x}`,role:x==="A"?"user":"admin",companyId:x==="B"?B:A};req.userId=req.user.id;res.locals.companyId=req.user.companyId;next();
      },
      requireRole:(...roles)=>(req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:"Forbidden"}),
      requireBookingOwnerAccess:customerAccess(pool,true),
      env:{ENABLE_CHATBOT_BOOKING_ROUTES:"true"},
      holdRateLimiter:createSharedRateLimiter(createMemoryRateLimitStore(),BOOKING_HOLD_RATE_POLICY,()=>clock),
    }));
    server=app.listen(0,"127.0.0.1"); await once(server,"listening");
    const request=async(path,body,company="A",key)=>{
      const headers={"content-type":"application/json","x-test-company":company,...(key?{"idempotency-key":key}:{})};
      const reply=await fetch(`http://127.0.0.1:${server.address().port}/api/chatbot/bookings${path}`,{method:"POST",headers,body:JSON.stringify(body)});
      return {status:reply.status,body:await reply.json()};
    };
    const acquired=await request("/holds",{calendarId:number,startsAt:T1,endsAt:T2});
    assert.equal(acquired.status,201,JSON.stringify(acquired.body));
    assert.equal((await request("/holds",{calendarId:number,startsAt:T1,endsAt:T2},"member")).status,403);
    assert.equal((await request("/holds",{calendarId:number,startsAt:T1,endsAt:T2},"revoked")).status,403);
    assert.equal((await request(`/holds/${acquired.body.id}/release`,{},"revoked")).status,403);
    // The existing workforce/assistant read tool uses the same tenant-pinned canonical service, not another scheduler.
    const availabilityTool=canonicalAvailabilityDefinition(createTenantAvailabilityBinding({pool,now}));
    const args={date:"2026-12-15",calendarId:calendar.id,durationMinutes:60};
    const toolContext={companyId:A,signal:new AbortController().signal};
    const available=await availabilityTool.handler(args,toolContext);
    assert.equal(availabilityTool.access,"read");
    assert.ok(!available.slots.some(s=>s.start===T1),"Assistant must not offer a live held time");
    assert.ok(available.note.includes("live temporary holds"));
    assert.ok(!JSON.stringify(available).includes(acquired.body.id),"Hold token must not leak to assistant");
    await assert.rejects(availabilityTool.handler(args,{...toolContext,companyId:B}),/Calendar not found/);
    assert.equal((await request(`/holds/${acquired.body.id}/release`,{},"B")).status,404);
    const body={calendarId:number,startsAt:T1,endsAt:T2,metadata:{customer_name:"Synthetic",customer_email:"synthetic@example.test"},holdId:acquired.body.id};
    assert.equal((await request("/bookings",body,"member","hold-route-stale-001")).status,403);
    const booking=await request("/bookings",body,"A","hold-route-repeat-001");
    assert.equal(booking.status,201,JSON.stringify(booking.body));
    assert.equal((await request("/bookings",body,"A","hold-route-repeat-001")).body.id,booking.body.id);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1",[A])).rows[0].n,1);
    assert.ok((await storage.findHold(A,acquired.body.id)).releasedAt);
  } finally {
    if(blocker){await blocker.query("ROLLBACK");blocker.release();}
    if(pending)await pending.catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    await scratch.drop();
  }
});
