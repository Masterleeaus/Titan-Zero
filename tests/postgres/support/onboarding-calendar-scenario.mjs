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
  await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('member'),('revoked')");
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('member',$1,'member'),('revoked',$1,'admin')",[A,B]);
  await db.query("DELETE FROM user_company_memberships WHERE user_id='revoked'");
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
  process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-onboarding-calendar-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
  const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
  const {generateShortAccessToken,authenticateToken}=await import('../../../server/middleware/auth.ts');
  const {registerOnboardingCalendarRoutes}=await import('../../../server/routes/core/onboarding-calendar-routes.ts');
  const {createDrizzleBookingStorage}=await import('../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts');
  const {createBookingService}=await import('../../../server/modules/chatbot/bookings/booking-service.ts');
  const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
  const {ensureInitialCalendar}=await import('../../../server/modules/chatbot/bookings/initial-calendar.ts');
  const app=express();app.use(express.json());registerOnboardingCalendarRoutes(app,{pool,authenticate:authenticateToken});
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
  const url='http://127.0.0.1:'+server.address().port+'/api/desk/business/onboarding/calendar';
  const token=(user,co)=>generateShortAccessToken(user,'admin',co);
  const owner=token('a-owner',A),other=token('b-owner',B);
  const body={version:1,name:'Business hours',timezone:'Australia/Melbourne',hours:[{day:1,start:'09:00',end:'17:00'}],bufferMinutes:15};
  async function call(auth,data=body,expected=200){
   const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},body:JSON.stringify(data)});
   const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result.data;
  }
  await call(null,body,401);await call(token('member',A),body,403);await call(token('revoked',A),body,403);await call(token('a-owner',B),body,403);
  await call(owner,{...body,companyId:B},400);
  await call(owner,{...body,timezone:'Invalid/Zone'},400);
  await call(owner,{...body,hours:[...body.hours,...body.hours]},400);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_booking_calendars')).rows[0].n,0);
  // Rollback must undo the calendar insert before a retry.
  await assert.rejects(withTenant(pool,A,async client=>{await ensureInitialCalendar(client,A,'a-owner',body);throw Error('forced rollback');}),/forced rollback/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_booking_calendars')).rows[0].n,0);
  const results=await Promise.all([call(owner),call(owner),call(owner)]);
  assert.deepEqual(results.map(x=>x.state).sort(),['created','existing','existing']);
  assert.ok(results.every(x=>x.calendar.companyId===A&&x.calendar.id===results[0].calendar.id));
  const original=(await db.query('SELECT * FROM chatbot_booking_calendars WHERE company_id=$1',[A])).rows[0];
  assert.equal(original.buffer_minutes,15);assert.equal(original.availability.monday.start,'09:00');
  assert.equal((await call(owner,{...body,name:'Never overwrite',bufferMinutes:30})).state,'existing');
  assert.deepEqual((await db.query('SELECT * FROM chatbot_booking_calendars WHERE company_id=$1',[A])).rows,[original]);
  const beta=await call(other,{...body,timezone:'UTC',hours:[]});
  assert.equal(beta.state,'created');assert.equal(beta.calendar.companyId,B);
  assert.notEqual(beta.calendar.id,results[0].calendar.id);
  const storage=createDrizzleBookingStorage({db:database.db});
  const service=createBookingService({storage,enabled:true});
  // Normal calendar creation shares the canonical lock but may intentionally add another calendar.
  await service.createCalendar(A,{name:'Second calendar',timezone:'UTC',availability:{},buffer_minutes:0});
  assert.deepEqual(await call(owner),{state:'existing',calendar:null});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_booking_calendars')).rows[0].n,3);
  for(const table of ['clients','business_services','chatbot_appointments'])assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0);
 }finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();
  if(pool)await pool.end();
  await db.end();await scratch.drop();
 }

console.log('ONBOARDING_CALENDAR_ACCEPTANCE_OK');
