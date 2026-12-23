import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import pg from "pg";
import express from "express";
import {drizzle} from "drizzle-orm/node-postgres";
import {prepareTenantPostgres,websiteWidgetsDefinition} from "../../scripts/tenant-postgres-prepare.mjs";
import {createScratchDatabase,enabled} from "./support/tenancy-migration-chain.mjs";
import {createBookingService} from "../../server/modules/chatbot/bookings/booking-service.ts";
import {createDrizzleBookingStorage} from "../../server/modules/chatbot/bookings/drizzle-booking-storage.ts";
import {withTenant} from "../../server/infrastructure/database/tenant-context.ts";
import {registerWidgetBookingRoute} from "../../server/modules/widget/widget-booking-route.ts";
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222",C="33333333-3333-4333-8333-333333333333";
test("actual mounted voice booking checks live session/widget authority, exact local time and canonical receipt without legacy write",{skip:!enabled,timeout:90000},async()=>{
 const scratch=await createScratchDatabase(),pool=new pg.Pool({connectionString:scratch.url,max:4});let server;
 try{
  await prepareTenantPostgres(scratch.url);
  // Replace fixture-only widget stub with exact base schema and migrated company columns.
  await pool.query("DROP TABLE website_widgets");
  await pool.query(websiteWidgetsDefinition());
  await pool.query("ALTER TABLE website_widgets ADD COLUMN company_id uuid");
  const baseSql=readFileSync(new URL("../../migrations/0000_damp_spectrum.sql",import.meta.url),"utf8");
  const table=name=>{const found=baseSql.split(/-->\s*statement-breakpoint/).map(s=>s.trim()).filter(s=>s.startsWith('CREATE TABLE "'+name+'" ('));assert.equal(found.length,1);return found[0];};
  await pool.query(table("widget_call_sessions"));await pool.query("ALTER TABLE widget_call_sessions ADD COLUMN company_id uuid");
  await pool.query(table("appointments"));
  await pool.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B'),($3,'C')",[A,B,C]);
  for(const [id,co] of [["widget-a",A],["widget-b",B],["widget-c",C]])await pool.query("INSERT INTO website_widgets(id,user_id,name,company_id,embed_token,appointment_booking_enabled,allowed_domains) VALUES($1::varchar,'fixture-owner','Site',$2,$1::varchar::text,true,ARRAY['site.example.test'])",[id,co]);
  let now=new Date("2027-02-01T00:00:00Z");
  const owner=createBookingService({storage:createDrizzleBookingStorage({db:drizzle(pool)}),enabled:true,now:()=>now,bridgeEvent:()=>{}});
  const hours=Object.fromEntries(["monday","tuesday","wednesday","thursday","friday","saturday","sunday"].map(d=>[d,{enabled:true,start:"09:00",end:"17:00"}]));
  const calA=(await owner.createCalendar(A,{name:"Desk",timezone:"Australia/Melbourne",availability:hours,buffer_minutes:0})).id;
  await owner.createCalendar(B,{name:"One",timezone:"UTC",availability:hours,buffer_minutes:0});
  await owner.createCalendar(B,{name:"Two",timezone:"UTC",availability:hours,buffer_minutes:0});
  const bridge=[],leads=[];
  const deps={db:drizzle(pool),env:{CHATBOT_BOOKINGS_ENABLED:"true"},now:()=>now,bridgeEvent:(...args)=>bridge.push(args),lead:async(...args)=>{leads.push(args);return {status:"saved"};}};
  const app=express();app.use(express.json());const router=express.Router();registerWidgetBookingRoute(router,deps);app.use("/api/public",router);
  server=await new Promise(r=>{const s=app.listen(0,"127.0.0.1",()=>r(s));});const base="http://127.0.0.1:"+server.address().port+"/api/public/widget/session/";
  let counter=0;
  async function session({company=A,widget="widget-a",status="active",age=5,setupAge=1,user="fixture-owner",ended=false,domain="site.example.test"}={}){
   const id=randomUUID(),token="ws_"+String(++counter).padStart(32,"0"),started=new Date(now.getTime()-age*1000);
   await pool.query("INSERT INTO widget_call_sessions(id,widget_id,user_id,company_id,session_token,status,started_at,created_at,ended_at,visitor_domain) VALUES($1,$2,$3,$4,$5,$6,$7::timestamp,$8::timestamp,$9::timestamp,$10)",[id,widget,user,company,token,status,started.toISOString(),new Date(started.getTime()-setupAge*1000).toISOString(),ended?now.toISOString():null,domain]);
   return {id,token};
  }
  const request={customerName:"Alex Caller",customerPhone:"+61400000001",customerEmail:null,appointmentDate:"2027-02-02",appointmentTime:"10:00",notes:"Back door"};
  async function call(s,body={},expected=200,origin="https://site.example.test"){
   const response=await fetch(base+s.id+"/book-appointment",{method:"POST",headers:{"content-type":"application/json",...(origin?{origin}:{})},body:JSON.stringify({sessionToken:s.token,...request,...body})});
   const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;
  }
  const count=async co=>(await pool.query("SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1",[co])).rows[0].n;
  const good=await session();
  await call(good,{sessionToken:"ws_"+"z".repeat(32)},404);
  await call(good,{companyId:B},400);
  await call(good,{},403,"https://other.example.test");await call(good,{},403,null);
  for(const bad of [await session({status:"pending"}),await session({status:"completed",ended:true}),await session({age:301}),await session({setupAge:121}),await session({company:B}),await session({company:null}),await session({user:"other"}),await session({domain:"wrong.example.test"})])await call(bad,{},403);
  await pool.query("UPDATE website_widgets SET appointment_booking_enabled=false WHERE id='widget-a'");await call(good,{},403);
  await pool.query("UPDATE website_widgets SET appointment_booking_enabled=true,status='disabled' WHERE id='widget-a'");await call(good,{},403);
  // A revocation racing a request must win before the locked commit check.
  await pool.query("UPDATE website_widgets SET status='active' WHERE id='widget-a'");
  const revoke=await pool.connect();
  try{await revoke.query("BEGIN");await revoke.query("UPDATE website_widgets SET status='paused' WHERE id='widget-a'");const pending=call(good,{},403);await new Promise(r=>setTimeout(r,50));await revoke.query("COMMIT");await pending;}finally{revoke.release();}
  await pool.query("UPDATE website_widgets SET status='active' WHERE id='widget-a'");
  for(const body of [{appointmentDate:"2027-02-31"},{appointmentDate:"2027-10-03",appointmentTime:"02:30"},{appointmentDate:"2027-04-04",appointmentTime:"02:30"},{appointmentTime:"25:00"},{appointmentDate:"tomorrow"},{customerName:{}}])await call(good,body,400);
  await call(good,{appointmentDate:"2027-01-30"},400);await call(good,{appointmentTime:"20:00"},422);
  await call(await session({company:B,widget:"widget-b"}),{},503);await call(await session({company:C,widget:"widget-c"}),{},503);
  assert.equal(await count(A),0);
  const concurrent=await Promise.all([call(good),call(good)]);
  const first=concurrent[0];assert.equal(first.appointmentId,concurrent[1].appointmentId);assert.equal(first.success,true);assert.equal(first.scheduledAt,"2027-02-01T23:00:00.000Z");
  const row=(await pool.query("SELECT company_id::text,calendar_id::text,status,customer_name,customer_phone FROM chatbot_appointments WHERE id=$1",[first.appointmentId])).rows[0];
  assert.deepEqual(row,{company_id:A,calendar_id:calA,status:"confirmed",customer_name:"Alex Caller",customer_phone:"+61400000001"});
  const retry=await call(good,{customerPhone:" +61400000001 "});assert.equal(retry.appointmentId,first.appointmentId);assert.match(retry.message,/No new booking/);assert.equal(await count(A),1);assert.equal(bridge.length,1);assert.equal(leads.length,1);assert.equal(bridge[0][2].bookingId,first.appointmentId);assert.equal(leads[0][2].sourceRef,first.appointmentId);
  // Same raw wall time after calendar timezone change must retain the original
  // idempotency key; the canonical fingerprint changes and refuses a duplicate.
  const originalCalendar=(await owner.listCalendars(A))[0];
  const changed=await owner.updateCalendar(A,calA,{name:"Desk",timezone:"UTC",availability:hours,buffer_minutes:0,expected_version:originalCalendar.version});
  const timezoneRetry=await call(good,{},409);assert.match(timezoneRetry.message,/earlier booking request/);
  assert.equal(await count(A),1);assert.equal(bridge.length,1);assert.equal(leads.length,1);
  await owner.updateCalendar(A,calA,{name:"Desk",timezone:"Australia/Melbourne",availability:hours,buffer_minutes:0,expected_version:changed.version});
  assert.equal((await call(good)).appointmentId,first.appointmentId);
  await call(good,{notes:"changed"},409);
  await call(await session(),{customerPhone:"+61400000002"},409);
  await owner.reschedule(A,first.appointmentId,{local_start:"2027-02-02T11:00"});
  const moved=await call(good,{},409);assert.match(moved.message,/earlier booking request/);assert.equal(moved.success,false);
  const another=await call(good,{appointmentTime:"12:00"});await owner.cancel(A,another.appointmentId);
  const cancelled=await call(good,{appointmentTime:"12:00"},409);assert.match(cancelled.message,/earlier booking request/);
  assert.equal(await count(A),2);assert.equal(bridge.length,2);assert.equal(leads.length,2);
  // Expiry can occur while waiting for a calendar lock AFTER the initial session
  // check. The late refusal must roll back the canonical row and request ledger.
  const nearExpiry=await session({age:299});const frozen=now;
  const heldCalendar=await pool.connect();
  const ledgerBefore=(await pool.query("SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE company_id=$1",[A])).rows[0].n;
  try{
   await heldCalendar.query("BEGIN");await heldCalendar.query("SELECT id FROM chatbot_booking_calendars WHERE id=$1 FOR UPDATE",[calA]);
   const waiting=call(nearExpiry,{appointmentTime:"13:00"},403);
   let blocked=false;
   for(let i=0;i<60&&!blocked;i++){const active=(await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%chatbot_booking_calendars%'")).rows[0].n;blocked=active>0;if(!blocked)await new Promise(r=>setTimeout(r,25));}
   assert.equal(blocked,true,"actual booking blocked on calendar row");
   now=new Date(frozen.getTime()+2000);await heldCalendar.query("COMMIT");await waiting;
  }finally{now=frozen;await heldCalendar.query("ROLLBACK").catch(()=>{});heldCalendar.release();}
  assert.equal(await count(A),2);assert.equal(bridge.length,2);assert.equal(leads.length,2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE company_id=$1",[A])).rows[0].n,ledgerBefore);
  // A fresh request racing an owner's timezone edit must use the committed
  // current calendar timezone, not the initial list snapshot. Both old/new
  // UTC times can be within Perth hours so availability alone cannot catch it.
  const editor=await pool.connect(),fresh=await session();
  try{
   await editor.query("BEGIN");await editor.query("UPDATE chatbot_booking_calendars SET timezone='Australia/Perth',version=version+1 WHERE id=$1",[calA]);
   const pending=call(fresh,{appointmentTime:"14:00"});
   let blocked=false;
   for(let i=0;i<60&&!blocked;i++){const active=(await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%chatbot_booking_calendars%'")).rows[0].n;blocked=active>0;if(!blocked)await new Promise(r=>setTimeout(r,25));}
   assert.equal(blocked,true,"fresh booking waits for timezone edit");
   await editor.query("COMMIT");const corrected=await pending;assert.equal(corrected.scheduledAt,"2027-02-02T06:00:00.000Z");
  }finally{await editor.query("ROLLBACK").catch(()=>{});editor.release();}
  assert.equal(await count(A),3);assert.equal(bridge.length,3);assert.equal(leads.length,3);
  assert.equal(await count(B),0);assert.equal(await count(C),0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM appointments")).rows[0].n,0);
  assert.equal(await withTenant(pool,B,async c=>(await c.query("SELECT id FROM chatbot_appointments WHERE id=$1",[first.appointmentId])).rows.length),0);
 }finally{if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});await pool.end();await scratch.drop();}
});
