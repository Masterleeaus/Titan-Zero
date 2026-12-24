// Mounted HTTP acceptance for owner calendar settings (#630, migration 0086): real JWT, desk_app role, tenant pin,
// owner/admin only, version check, and minimum notice applied to free times and bookings.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
assert.ok(enabled,'Disposable PostgreSQL opt-in required');
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
 let server,pool,authPool;
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0056_chatbot_booking_staff_hours','0086_booking_calendar_settings','0088_booking_series'])await db.query(readMigration(m));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-admin'),('b-owner'),('member')");
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-admin',$1,'admin'),('b-owner',$2,'owner'),('member',$1,'member')",[A,B]);
  const cal=(await db.query(`INSERT INTO chatbot_booking_calendars(company_id,name,timezone,availability,buffer_minutes)
   VALUES($1,'Crew','Australia/Melbourne',$2,0) RETURNING id,calendar_number`,[A,{tuesday:{enabled:true,start:'00:00',end:'23:59',breaks:[{start:'12:00',end:'13:00'}]}}])).rows[0];
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
  process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-calendar-settings-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
  const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
  const {generateShortAccessToken,authenticateToken}=await import('../../../server/middleware/auth.ts');
  const {registerCalendarSettingsRoutes}=await import('../../../server/routes/core/calendar-settings-routes.ts');
  const {createDrizzleBookingStorage}=await import('../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts');
  const {createBookingService}=await import('../../../server/modules/chatbot/bookings/booking-service.ts');
  const app=express();app.use(express.json());registerCalendarSettingsRoutes(app,{pool,authenticate:authenticateToken});
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
  const url=n=>'http://127.0.0.1:'+server.address().port+'/api/desk/business/booking-calendars/'+n+'/settings';
  const token=(user,co)=>generateShortAccessToken(user,'admin',co);
  const owner=token('a-owner',A);
  async function call(method,auth,n,data,expected){
   const response=await fetch(url(n),{method,headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
   const text=await response.text();
   assert.ok((response.headers.get('content-type')??'').includes('application/json'),'JSON expected, got '+response.status+' '+text.slice(0,120));
   const result=JSON.parse(text);assert.equal(response.status,expected,method+' '+n+': '+text);return result.data;
  }
  const n=cal.calendar_number;
  await call('GET',null,n,undefined,401);
  await call('GET',token('member',A),n,undefined,403);
  await call('GET',token('b-owner',B),n,undefined,404);
  await call('GET',token('a-owner',B),n,undefined,403);
  await call('GET',owner,'abc',undefined,400);
  const read=await call('GET',owner,n,undefined,200);
  assert.equal(read.id,n);assert.equal(read.version,1);assert.equal(read.minNoticeMinutes,0);
  assert.deepEqual(read.availability.tuesday.breaks,[{start:'12:00',end:'13:00'}]);
  const settings={name:read.name,timezone:read.timezone,availability:read.availability,buffer_minutes:15,min_notice_minutes:1440,slot_interval_minutes:30,expected_version:1};
  await call('PUT',owner,n,{...settings,min_notice_minutes:43201},422);
  await call('PUT',owner,n,{...settings,expected_version:undefined},422);
  await call('PUT',owner,n,{...settings,companyId:B},422);
  await call('PUT',token('b-owner',B),n,settings,404);
  // Two owners save from the same screen at once: exactly one wins, the other is told to reload.
  const raced=await Promise.allSettled([call('PUT',owner,n,settings,200),call('PUT',token('a-admin',A),n,settings,200)]);
  assert.equal(raced.filter(r=>r.status==='fulfilled').length,1,'exactly one concurrent edit is saved');
  await call('PUT',owner,n,settings,409);
  const now=await call('GET',owner,n,undefined,200);
  assert.equal(now.version,2);assert.equal(now.bufferMinutes,15);assert.equal(now.minNoticeMinutes,1440);assert.equal(now.slotIntervalMinutes,30);
  assert.deepEqual(now.availability.tuesday.breaks,[{start:'12:00',end:'13:00'}],'breaks are kept through an edit');
  await call('PUT',owner,n,{...settings,slot_interval_minutes:3,expected_version:2},422);
  // The saved notice reaches the booking service on the same tables.
  const NOW=new Date('2026-12-14T00:00:00Z');
  const service=createBookingService({storage:createDrizzleBookingStorage({db:database.db,now:()=>NOW}),now:()=>NOW,enabled:true});
  await assert.rejects(service.book(A,{calendar_id:cal.id,customer_name:'Sam',customer_email:'sam@example.com',starts_at:'2026-12-14T13:30:00Z',ends_at:'2026-12-14T14:30:00Z'}),e=>e.status===422&&/notice/.test(e.message));
  const free=await service.getAvailability(A,cal.id,{from:'2026-12-14T13:00:00Z',to:'2026-12-15T13:00:00Z',duration_minutes:60});
  assert.ok(free.slots.length>0&&free.slots.every(s=>Date.parse(s.start)>=NOW.getTime()+86400000));
  assert.ok(!free.slots.some(s=>Date.parse(s.start)<Date.parse('2026-12-15T02:00:00Z')&&Date.parse(s.end)>Date.parse('2026-12-15T01:00:00Z')),'the lunch break stays closed');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_appointments')).rows[0].n,0);
 }finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();
  if(pool)await pool.end();
  await db.end();await scratch.drop();
 }

console.log('CALENDAR_SETTINGS_ACCEPTANCE_OK');
