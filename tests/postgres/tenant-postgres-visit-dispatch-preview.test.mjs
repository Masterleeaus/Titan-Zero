import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createJobVisit,assignJobVisit,changeJobVisit} from '../../server/modules/business/job-visit-store.mjs';
import {bindBookingCustomer,createQuoteForBooking,createJobWithBookingVisit} from '../../server/modules/business/booking-quote-store.mjs';
import {readVisitDispatchPreview} from '../../server/modules/business/visit-dispatch-preview.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const U='33333333-3333-4333-8333-333333333333',W='44444444-4444-4444-8444-444444444444',X='55555555-5555-4555-8555-555555555555';
test('native dispatch preview: real tenant SQL, overlapping visits, adjacency, cancellation, no authority or write',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url});
 await db.connect();
 try{
  await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await db.query(readMigration('0010c_chatbot'));
  await db.query(readMigration('0014_workforce_tool_tables'));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  for(const m of ['0044_clients_properties','0046_business_services','0047_quote_job_foundation','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0056_chatbot_booking_staff_hours','0072_booking_quote_reissue','0086_booking_calendar_settings','0087_booking_series']) await db.query(readMigration(m));
  await db.query("INSERT INTO users(id,name) VALUES('a-owner','Owner A'),('b-owner','Owner B'),($1,'Alex'),($2,'Wren'),($3,'Outside')",[U,W,X]);
  await db.query("INSERT INTO user_company_memberships VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),($3,$1,'member'),($4,$1,'member'),($5,$2,'member')",[A,B,U,W,X]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const client=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const job=async()=> (await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',11000,'AUD') RETURNING id",[A,client])).rows[0].id;
  const j1=await job(),j2=await job(),j3=await job();
  const start=new Date('2030-01-01T00:00:00Z'),end=new Date('2030-01-01T01:00:00Z'),later=new Date('2030-01-01T02:00:00Z');
  const target=await scope(A,c=>createJobVisit(c,A,j1,start,end));
  const occupied=await scope(A,c=>createJobVisit(c,A,j2,start,end));
  const adjacent=await scope(A,c=>createJobVisit(c,A,j3,end,later));
  await scope(A,c=>assignJobVisit(c,A,j2,occupied.id,U));
  await scope(A,c=>assignJobVisit(c,A,j3,adjacent.id,W));
  const input={jobId:j1,visitId:target.id};
  const read=(options=input)=>scope(A,c=>readVisitDispatchPreview(c,A,'a-owner',options));
  // Jan 1 2030 is Tuesday; Melbourne 11:00–12:00 for the target.
  const hours=JSON.stringify({tuesday:{enabled:true,start:'10:00',end:'13:00'}});
  await db.query("INSERT INTO chatbot_booking_staff_hours(company_id,staff_user_id,timezone,availability) VALUES($1,$2,'Australia/Melbourne',$3::jsonb),($1,$4,'Australia/Melbourne',$3::jsonb)",[A,U,hours,W]);
  // Foreign hours for a different worker must not change this company's preview.
  await db.query("INSERT INTO chatbot_booking_staff_hours(company_id,staff_user_id,timezone,availability) VALUES($1,$2,'UTC','{}'::jsonb)",[B,X]);
  const before=(await db.query('SELECT * FROM visits ORDER BY id')).rows;
  const data=await read();
  assert.deepEqual(data.rows.map(r=>[r.id,r.conflict]),[[U,'overlapping_active_visit'],[W,'no_visit_overlap_observed']]);
  assert.equal(data.proposalOnly,true);assert.equal(data.grantsAuthority,false);
  assert.deepEqual(data.rows.map(r=>r.hoursCoverage),['within_configured_hours','within_configured_hours']);
  assert.deepEqual(data.rows.map(r=>r.availability),['blocked','review_required']);
  assert.deepEqual(data.rows[1].travelGaps,[{direction:'next',gapMinutes:0,siteRelation:'property_unknown',readiness:'travel_evidence_missing'}]);
  assert.ok(data.rows[1].reasons.includes('travel_evidence_missing'));
  assert.equal(data.travelDurationsVerified,false);
  await db.query("INSERT INTO chatbot_booking_staff_time_off(company_id,staff_user_id,starts_at,ends_at,reason) VALUES($1,$2,$3,$4,'private reason')",[A,W,start,end]);
  const leave=await read();
  assert.equal(leave.rows[1].timeOffConflict,true);
  assert.equal(leave.rows[1].availability,'blocked');
  assert.doesNotMatch(JSON.stringify(leave),/private reason/);
  await db.query("DELETE FROM chatbot_booking_staff_time_off WHERE company_id=$1 AND staff_user_id=$2",[A,W]);
  await db.query("UPDATE chatbot_booking_staff_hours SET availability='{}'::jsonb WHERE company_id=$1 AND staff_user_id=$2",[A,W]);
  assert.equal((await read()).rows[1].hoursCoverage,'outside_configured_hours');
  await db.query("DELETE FROM chatbot_booking_staff_hours WHERE company_id=$1 AND staff_user_id=$2",[A,W]);
  assert.equal((await read()).rows[1].availability,'review_required');
  assert.deepEqual(await scope(B,c=>readVisitDispatchPreview(c,B,'b-owner',input)),null);
  await assert.rejects(scope(A,c=>readVisitDispatchPreview(c,A,U,input)),{code:'42501'});
  assert.deepEqual((await read({...input,search:'Wren',limit:1})).rows.map(r=>r.id),[W]);
  assert.deepEqual((await read({...input,limit:1,offset:1})).rows.map(r=>r.id),[W]);
  assert.deepEqual((await db.query('SELECT * FROM visits ORDER BY id')).rows,before);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,0);
  // Existing canonical booking tables, not a synthetic reservation store.
  const calendar=(await db.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone,buffer_minutes) VALUES($1,'Dispatch','Australia/Melbourne',15) RETURNING id",[A])).rows[0].id;
  const foreignCal=(await db.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Foreign','UTC') RETURNING id",[B])).rows[0].id;
  const appointment=async(co,cal,worker,from,to,status='confirmed')=>(await db.query("INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,staff_user_id,status) VALUES($1,$2,'Private customer',$3,$4,$5,$6) RETURNING id",[co,cal,from,to,worker,status])).rows[0].id;
  // Waitlist, calendar-only and foreign records cannot become worker-specific conflicts.
  await appointment(A,calendar,W,start,end,'waitlisted');
  await appointment(B,foreignCal,X,start,end);
  const unstaffed=await appointment(A,calendar,null,start,end);
  assert.equal((await read()).rows[1].bookingConflict,false);
  await db.query("DELETE FROM chatbot_appointments WHERE id=$1",[unstaffed]);
  const reserved=await appointment(A,calendar,W,end,later);
  assert.equal((await read()).rows[1].bookingConflict,true,'persisted buffer overlaps adjacent slot');
  assert.ok((await read()).rows[1].reasons.includes('confirmed_booking_conflict'));
  assert.doesNotMatch(JSON.stringify(await read()),/Private customer/);
  await db.query("UPDATE chatbot_appointments SET status='cancelled',cancelled_at=now(),cancelled_by='owner',version=version+1 WHERE id=$1",[reserved]);
  assert.equal((await read()).rows[1].bookingConflict,false);
  const hold=(await db.query("INSERT INTO chatbot_booking_holds(company_id,calendar_id,staff_user_id,starts_at,ends_at,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes') RETURNING id",[A,calendar,W,end,later])).rows[0].id;
  assert.equal((await read()).rows[1].holdConflict,true);
  await db.query("UPDATE chatbot_booking_holds SET released_at=now() WHERE id=$1",[hold]);
  assert.equal((await read()).rows[1].holdConflict,false);
  await db.query("INSERT INTO chatbot_booking_holds(company_id,calendar_id,staff_user_id,starts_at,ends_at,created_at,expires_at) VALUES($1,$2,$3,$4,$5,now()-interval '20 minutes',now()-interval '10 minutes')",[A,calendar,W,start,end]);
  assert.equal((await read()).rows[1].holdConflict,false);
  // Preview is advisory; actual assignment still refuses a conflicting worker.
  await assert.rejects(scope(A,c=>assignJobVisit(c,A,j1,target.id,U)),/overlapping visit/);
  await scope(A,c=>changeJobVisit(c,A,j2,occupied.id,'cancelled'));
  assert.equal((await read()).rows[0].conflict,'no_visit_overlap_observed');
  await scope(A,c=>assignJobVisit(c,A,j1,target.id,U));
  assert.equal((await read()).rows[0].conflict,'no_visit_overlap_observed');
  await scope(A,c=>changeJobVisit(c,A,j1,target.id,'cancelled'));
  assert.equal(await read(),null);
  // Real approved booking-to-visit handoff; an exact linked visit does not conflict with itself.
  // Known same/different site identity: bounded next/previous gaps, no coordinates guessed.
  const site=(await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'Site One') RETURNING id",[A,client])).rows[0].id;
  const site2=(await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'Site Two') RETURNING id",[A,client])).rows[0].id;
  const siteJob=async(property)=>(await db.query("INSERT INTO work_orders(company_id,client_id,property_id,title,status,total_cents,currency) VALUES($1,$2,$3,'Site job','draft',11000,'AUD') RETURNING id",[A,client,property])).rows[0].id;
  const targetJob=await siteJob(site), sameJob=await siteJob(site), differentJob=await siteJob(site2);
  const tStart=new Date('2030-01-04T02:00:00Z'),tEnd=new Date('2030-01-04T03:00:00Z');
  const siteTarget=await scope(A,c=>createJobVisit(c,A,targetJob,tStart,tEnd));
  const prior=await scope(A,c=>createJobVisit(c,A,sameJob,new Date('2030-01-04T00:00:00Z'),new Date('2030-01-04T01:45:00Z')));
  const next=await scope(A,c=>createJobVisit(c,A,differentJob,tEnd,new Date('2030-01-04T04:00:00Z')));
  await scope(A,c=>assignJobVisit(c,A,sameJob,prior.id,W));
  await scope(A,c=>assignJobVisit(c,A,differentJob,next.id,W));
  const travel=await read({jobId:targetJob,visitId:siteTarget.id});
  assert.deepEqual(travel.rows[1].travelGaps,[
   {direction:'previous',gapMinutes:15,siteRelation:'same_recorded_property',readiness:'same_property_recorded'},
   {direction:'next',gapMinutes:0,siteRelation:'different_recorded_property',readiness:'travel_evidence_missing'}
  ]);
  assert.doesNotMatch(JSON.stringify(travel),/Site One|Site Two/);
  await scope(A,c=>changeJobVisit(c,A,differentJob,next.id,'cancelled'));
  assert.equal((await read({jobId:targetJob,visitId:siteTarget.id})).rows[1].travelGaps.length,1);
  const service=(await db.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Cleaning','hourly',10000,'AUD',60) RETURNING id",[A])).rows[0].id;
  const from=new Date('2030-01-02T00:00:00Z'),to=new Date('2030-01-02T01:00:00Z');
  const booking=(await db.query("INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,staff_user_id,price_cents,currency,service_id,service_version) VALUES($1,$2,'Private linked customer',$3,$4,$5,10000,'AUD',$6,1) RETURNING id",[A,calendar,from,to,U,service])).rows[0].id;
  await scope(A,c=>bindBookingCustomer(c,A,booking,{clientId:client,verified:true},'a-owner'));
  const quote=(await scope(A,c=>createQuoteForBooking(c,A,booking,{clientId:client,serviceId:service,taxRateBps:0}))).quote.id;
  await db.query("UPDATE estimates SET status='sent',sent_at=now() WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[quote]);
  const linked=await scope(A,c=>createJobWithBookingVisit(c,A,quote,'Linked'));
  const own=await read({jobId:linked.id,visitId:linked.visitId});
  assert.equal(own.rows[0].bookingConflict,false);
  assert.equal(own.rows[0].conflict,'no_visit_overlap_observed');
  const otherJob=await job();
  const other=await scope(A,c=>createJobVisit(c,A,otherJob,from,to));
  const duplicate=await read({jobId:otherJob,visitId:other.id});
  assert.equal(duplicate.rows[0].conflict,'overlapping_active_visit');
  assert.equal(duplicate.rows[0].bookingConflict,false,'matching active linked visit already explains overlap');
  const bufferOnly=await scope(A,c=>createJobVisit(c,A,otherJob,to,new Date('2030-01-02T02:00:00Z')));
  assert.equal((await read({jobId:otherJob,visitId:bufferOnly.id})).rows[0].bookingConflict,true,'linked visit must not hide buffer-only conflict');
 }finally{await pool.end();await db.end();await scratch.drop();}
});
