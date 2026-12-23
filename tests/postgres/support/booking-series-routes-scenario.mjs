// Actual HTTP + signed native JWT + live owner/admin membership + canonical PostgreSQL booking rows.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import pg from 'pg';
import express from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createScratchDatabase, enabled, readMigration } from './tenancy-migration-chain.mjs';
import { prepareTenantPostgres } from '../../../scripts/tenant-postgres-prepare.mjs';
import { createDrizzleBookingStorage } from '../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
import { createBookingService } from '../../../server/modules/chatbot/bookings/booking-service.ts';
import { createBookingRoutesService } from '../../../server/modules/chatbot/booking-routes/bookings-adapter.ts';
import { createBookingRouter } from '../../../server/modules/chatbot/booking-routes/router.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
assert.ok(enabled,'Disposable PostgreSQL opt-in required');
async function main(){
 const scratch=await createScratchDatabase();
 const pool=new pg.Pool({connectionString:scratch.url});
 let listener,database;
 try{
  await prepareTenantPostgres(scratch.url);
  await pool.query(readMigration('0041_company_invitations'));
  await pool.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  await pool.query("INSERT INTO users(id) VALUES('series-owner'),('series-other'),('series-member'),('series-revoked')");
  await pool.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('series-owner',$1,'owner'),('series-other',$2,'owner'),('series-member',$1,'member'),('series-revoked',$1,'admin')",[A,B]);
  const clock=()=>new Date('2027-01-01T00:00:00Z');
  const storage=createDrizzleBookingStorage({db:drizzle(pool),now:clock});
  const service=createBookingService({storage,now:clock,enabled:true});
  const cal=await service.createCalendar(A,{name:'Cleans',timezone:'Australia/Melbourne',availability:Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(day=>[day,{enabled:true,start:'00:00',end:'23:59'}]))});
  const calendarId=await storage.calendarNumberOf(A,cal.id);
  process.env.DATABASE_URL=scratch.url; process.env.JWT_SECRET='series-test-only-jwt-secret';process.env.NODE_ENV='test';
  delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
  database=await import('../../../server/db.ts');
  const {generateShortAccessToken,authenticateToken,requireRole}=await import('../../../server/middleware/auth.ts');
  const {requireCompanyScope}=await import('../../../server/middleware/company-scope.ts');
  const {customerAccess}=await import('../../../server/routes/core/customer-access.ts');
  const token=(user,company,role='admin')=>generateShortAccessToken(user,role,company);
  const owner=token('series-owner',A,'user'),other=token('series-other',B),member=token('series-member',A),revoked=token('series-revoked',A);
  const router=createBookingRouter({service:createBookingRoutesService({service,storage}),authenticate:authenticateToken,requireRole,requireBookingOwnerAccess:customerAccess(pool,true),env:{ENABLE_CHATBOT_BOOKING_ROUTES:'true'}});
  const app=express();app.use('/api/chatbot/bookings',authenticateToken,requireCompanyScope(),router);
  listener=app.listen(0,'127.0.0.1');await once(listener,'listening');
  const base='http://127.0.0.1:'+listener.address().port+'/api/chatbot/bookings';
  const call=async(method,path,auth,input,key='series-pg-test-0001')=>{
   const headers={'content-type':'application/json','idempotency-key':key,...(auth?{authorization:'Bearer '+auth}:{})};
   const response=await fetch(base+path,{method,headers,...(input===undefined?{}:{body:JSON.stringify(input)})});
   return {status:response.status,json:await response.json()};
  };
  const input={calendarId,startsAt:'2027-03-22T22:00:00Z',endsAt:'2027-03-23T00:00:00Z',metadata:{customer_name:'Pat',customer_email:'pat@example.invalid'},repeatEvery:'week',repeatCount:4};
  assert.equal((await call('POST','/series',null,input)).status,401);
  assert.equal((await call('POST','/series',member,input)).status,403,'native member with platform admin JWT must not write');
  assert.equal((await call('POST','/series',token('series-owner',B),input)).status,403);
  await pool.query("DELETE FROM user_company_memberships WHERE user_id='series-revoked'");
  assert.equal((await call('POST','/series',revoked,input)).status,403);
  const created=await call('POST','/series',owner,input);assert.equal(created.status,201,JSON.stringify(created));
  const {seriesId,appointments}=created.json;
  assert.equal(appointments.length,4);
  assert.deepEqual((await call('POST','/series',owner,input)).json,created.json);
  assert.equal((await call('GET','/series/'+seriesId,other)).status,404);
  assert.equal((await call('GET','/series/'+seriesId,member)).status,403);
  const expectedVisits=appointments.slice(1).map(x=>({id:x.id,version:x.version}));
  const cancel={fromVisit:2,expectedVisits};
  const stale={fromVisit:2,expectedVisits:expectedVisits.map((x,i)=>i===0?{...x,version:99}:x)};
  assert.equal((await call('POST','/series/'+seriesId+'/cancel',owner,stale)).status,409);
  assert.equal((await call('POST','/series/'+seriesId+'/cancel',other,cancel)).status,404);
  assert.ok((await pool.query("SELECT status FROM chatbot_appointments WHERE series_id=$1",[seriesId])).rows.every(x=>x.status==='confirmed'));
  const cancelled=await call('POST','/series/'+seriesId+'/cancel',owner,cancel);assert.equal(cancelled.status,200,JSON.stringify(cancelled));
  assert.deepEqual(cancelled.json.appointments.map(x=>x.status),['confirmed','cancelled','cancelled','cancelled']);
  assert.deepEqual((await pool.query("SELECT status FROM chatbot_appointments WHERE series_id=$1 ORDER BY series_index",[seriesId])).rows.map(x=>x.status),['confirmed','cancelled','cancelled','cancelled']);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE operation='series' AND company_id=$1",[A])).rows[0].n,1);
 }finally{
  if(listener)await new Promise(resolve=>listener.close(resolve));
  await pool.end();if(database){await database.pool.end();if(database.authPool!==database.pool)await database.authPool.end();}
  await scratch.drop();
 }
}
await main();
console.log("BOOKING_SERIES_HTTP_ACCEPTANCE_OK");
