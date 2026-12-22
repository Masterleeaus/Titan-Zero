// Operations booking reads on canonical records (#489), against a disposable PostgreSQL database.
// booking_requests.list and booking_requests.get go through the workforce read tools to chatbot_appointments,
// tenant-pinned by withTenant on the restricted desk_app role, with dates in the calendar's own timezone.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createCanonicalBookingReads } from '../../server/workforce/tools/canonical-booking-read-store.ts';
import { createCanonicalFinanceReadStore } from '../../server/workforce/tools/canonical-finance-read-store.ts';
import { createReadToolSpecs } from '../../server/workforce/tools/read-handlers.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';

test('booking read tools return only the pinned company’s canonical bookings, in calendar-local time', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(), admin=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await admin.connect();
  await ensureRestrictedRole(admin);
  await admin.query('CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)');
  await admin.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await admin.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await admin.query(readMigration('0010c_chatbot'));
  await admin.query(readMigration('0014_workforce_tool_tables'));
  await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  for(const m of ['0044_clients_properties','0046_business_services','0047_quote_job_foundation','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0086_booking_calendar_settings','0087_booking_series']) await admin.query(readMigration(m));
  await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');

  const service=(await admin.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Cleaning','hourly',10000,'AUD',90) RETURNING id",[A])).rows[0].id;
  const calA=(await admin.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Main','Australia/Melbourne') RETURNING id",[A])).rows[0].id;
  const calB=(await admin.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Main','UTC') RETURNING id",[B])).rows[0].id;
  const book=async(co,cal,name,start,end,status,svc=null)=>(await admin.query(
   `INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,customer_email,customer_phone,starts_at,ends_at,status,price_cents,currency,service_id,service_version)
    VALUES($1,$2,$3,'private@example.test','+61400000000',$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
   [co,cal,name,start,end,status,svc?15000:null,svc?'AUD':null,svc,svc?1:null])).rows[0].id;
  // 22:30 UTC on 15 Dec is 09:30 on 16 Dec in Melbourne (UTC+11).
  const morning=await book(A,calA,'Morning customer','2026-12-15T22:30:00Z','2026-12-16T00:00:00Z','confirmed',service);
  const waitlist=await book(A,calA,'Waitlist customer','2026-12-20T03:00:00Z','2026-12-20T04:00:00Z','waitlisted');
  const cancelled=await book(A,calA,'Cancelled customer','2026-12-10T23:00:00Z','2026-12-11T00:00:00Z','cancelled');
  const other=await book(B,calB,'Other company','2026-12-16T09:00:00Z','2026-12-16T10:00:00Z','confirmed');

  const finance=createCanonicalFinanceReadStore({pool,bookings:createCanonicalBookingReads({pool,appRole:'desk_app'}),appRole:'desk_app'});
  const tools=Object.fromEntries(createReadToolSpecs(finance).map(spec=>[spec.id,spec.run]));

  const listA=await tools['booking_requests.list'](A,{});
  assert.deepEqual(listA.rows.map(r=>r.id),[cancelled,morning,waitlist]);
  const byId=Object.fromEntries(listA.rows.map(r=>[r.id,r]));
  assert.deepEqual(byId[morning],{id:morning,contactName:'Morning customer',appointmentDate:'2026-12-16',appointmentTime:'09:30',duration:90,serviceName:'Cleaning',status:'confirmed'});
  assert.equal(byId[waitlist].appointmentTime,'14:00');
  assert.equal(byId[waitlist].serviceName,null);
  // No contact details leave the read.
  assert.ok(!JSON.stringify(listA).includes('private@example.test'));
  assert.ok(!JSON.stringify(listA).includes('+61400000000'));

  assert.deepEqual((await tools['booking_requests.list'](A,{status:'confirmed'})).rows.map(r=>r.id),[morning]);
  assert.deepEqual((await tools['booking_requests.list'](A,{status:'waitlisted'})).rows.map(r=>r.id),[waitlist]);
  // Local dates: the morning booking is on 16 Dec in Melbourne, though 15 Dec in UTC.
  assert.deepEqual((await tools['booking_requests.list'](A,{fromDate:'2026-12-16',toDate:'2026-12-16'})).rows.map(r=>r.id),[morning]);
  assert.deepEqual((await tools['booking_requests.list'](A,{toDate:'2026-12-15'})).rows.map(r=>r.id),[cancelled]);
  await assert.rejects(tools['booking_requests.list'](A,{status:'pending'}),/confirmed, waitlisted or cancelled/);

  assert.equal((await tools['booking_requests.get'](A,{id:morning})).row.appointmentDate,'2026-12-16');
  assert.deepEqual(await tools['booking_requests.get'](A,{id:other}),{found:false,row:null});

  const listB=await tools['booking_requests.list'](B,{});
  assert.deepEqual(listB.rows.map(r=>r.id),[other]);
  assert.equal(listB.rows[0].appointmentTime,'09:00');

  // A company id in the input is refused; the company only comes from the caller.
  await assert.rejects(tools['booking_requests.list'](A,{companyId:B}));
  // Reads change nothing.
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM chatbot_appointments')).rows[0].n,4);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE version<>1')).rows[0].n,0);
 }finally{await pool.end();await admin.end();await scratch.drop();}
});
