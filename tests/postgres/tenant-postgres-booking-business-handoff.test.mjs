import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {bindBookingCustomer,createQuoteForBooking,createJobWithBookingVisit,lockQuoteForTransition,inspectBookingQuoteReissue,reissueBookingQuote} from '../../server/modules/business/booking-quote-store.mjs';
import {createJobFromApprovedQuote} from '../../server/modules/business/quote-job-store.mjs';
import {assignJobVisit,createJobVisit,changeJobVisit} from '../../server/modules/business/job-visit-store.mjs';
import {drizzle} from 'drizzle-orm/node-postgres';
import {sql} from 'drizzle-orm';
import {createBookingService} from '../../server/modules/chatbot/bookings/booking-service.ts';
import {createDrizzleBookingStorage} from '../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',U='33333333-3333-4333-8333-333333333333';
test('canonical booking to quote to one scheduled job/visit, with tenant and rollback guards',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url});
 await db.connect();
 try{
  await ensureRestrictedRole(db);
  await db.query('CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)');
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await db.query(readMigration('0010c_chatbot'));
  await db.query(readMigration('0014_workforce_tool_tables'));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query('INSERT INTO users(id) VALUES($1)',[U]);
  await db.query("INSERT INTO user_company_memberships VALUES($1,$2,'owner')",[U,A]);
  // Intentionally requires the real reviewed booking migration, not an invented stub.
  for(const m of ['0044_clients_properties','0046_business_services','0047_quote_job_foundation','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0086_booking_calendar_settings','0088_booking_series'])await db.query(readMigration(m));
  await db.query(readMigration('0054_booking_quote_link'));
  await db.query(readMigration('0054_booking_quote_link','down'));
  await db.query(readMigration('0054_booking_quote_link'));
  await db.query(readMigration('0072_booking_quote_reissue'));
  await db.query(readMigration('0072_booking_quote_reissue','down'));
  await db.query(readMigration('0072_booking_quote_reissue'));
  await db.query(readMigration('0102_booking_linked_visit_overlap'));
  await db.query(readMigration('0102_booking_linked_visit_overlap','down'));
  await db.query(readMigration('0102_booking_linked_visit_overlap'));
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const service=(await db.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Cleaning','hourly',10000,'AUD',90) RETURNING id",[A])).rows[0].id;
  const calendar=(await db.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone) VALUES($1,'Main','Australia/Melbourne') RETURNING id",[A])).rows[0].id;
  const createBooking=async(start,end,price=15000,staff=U,calendarId=calendar)=>(await db.query("INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,blocked_range,staff_user_id,price_cents,currency,service_id,service_version) VALUES($1,$2,'Customer',$3,$4,tstzrange($3,$4,'[)'),$5,$6,'AUD',$7,1) RETURNING id",[A,calendarId,start,end,staff,price,service])).rows[0].id;
  const start=new Date('2027-01-02T00:00:00Z'),end=new Date('2027-01-02T01:30:00Z');
  const booking=await createBooking(start,end);
  const input={clientId:customer,serviceId:service,taxRateBps:1000};
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  assert.equal(await scope(B,c=>createQuoteForBooking(c,B,booking,input)),null);
  await assert.rejects(scope(A,c=>createQuoteForBooking(c,A,booking,input)),/customer.*reconciliation/);
  const match={clientId:customer,verified:true};
  const [bound,rebound]=await Promise.all([scope(A,c=>bindBookingCustomer(c,A,booking,match,U)),scope(A,c=>bindBookingCustomer(c,A,booking,match,U))]);
  assert.equal(Number(bound.created)+Number(rebound.created),1);
  assert.equal(bound.verifiedBy,U);assert.equal(rebound.verifiedBy,U);
  const wrongCustomer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Other customer') RETURNING id",[A])).rows[0].id;
  await assert.rejects(scope(A,c=>createQuoteForBooking(c,A,booking,{...input,clientId:wrongCustomer})),/customer.*reconciliation/);
  await assert.rejects(scope(A,c=>bindBookingCustomer(c,A,booking,{clientId:wrongCustomer,verified:true},U)),/customer.*reconciliation/);
  assert.equal(await scope(B,c=>bindBookingCustomer(c,B,booking,match,U)),null);
  await assert.rejects(scope(A,c=>c.query("UPDATE chatbot_booking_customer_links SET client_id=$3 WHERE company_id=$1 AND booking_id=$2",[A,booking,wrongCustomer])),{code:'42501'});

  const [first,retry]=await Promise.all([scope(A,c=>createQuoteForBooking(c,A,booking,input)),scope(A,c=>createQuoteForBooking(c,A,booking,input))]);
  assert.equal(first.quote.id,retry.quote.id);assert.equal(Number(first.created)+Number(retry.created),1);
  const quote=first.quote.id;
  assert.deepEqual([first.quote.subtotalCents,first.quote.taxCents,first.quote.totalCents],[15000,1500,16500]);
  await assert.rejects(scope(A,c=>createJobWithBookingVisit(c,A,quote,'Clean')),/approved/);
  await db.query("UPDATE estimates SET status='sent',sent_at=now() WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[quote]);
  // Privileged reconciliation/import may change the binding. Refuse an
  // old approval if its customer identity no longer matches the live link.
  await db.query('UPDATE chatbot_booking_customer_links SET client_id=$3 WHERE company_id=$1 AND booking_id=$2',[A,booking,wrongCustomer]);
  await assert.rejects(scope(A,c=>createJobWithBookingVisit(c,A,quote,'Wrong customer')),/customer.*reconciliation/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM work_orders WHERE company_id=$1',[A])).rows[0].n,0);
  await db.query('UPDATE chatbot_booking_customer_links SET client_id=$3 WHERE company_id=$1 AND booking_id=$2',[A,booking,customer]);
  // Direct job conversion is prohibited from committing a booking without its visit.
  await assert.rejects(scope(A,c=>createJobFromApprovedQuote(c,A,quote,'Bypass')),{code:'23514'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM work_orders WHERE company_id=$1',[A])).rows[0].n,0);
  await assert.rejects(scope(A,async c=>{await createJobWithBookingVisit(c,A,quote,'Clean');throw Error('rollback sentinel');}),/rollback sentinel/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM visits WHERE company_id=$1',[A])).rows[0].n,0);
  const [job,again]=await Promise.all([scope(A,c=>createJobWithBookingVisit(c,A,quote,'Clean')),scope(A,c=>createJobWithBookingVisit(c,A,quote,'Clean'))]);
  assert.equal(job.id,again.id);assert.equal(job.visitId,again.visitId);assert.equal(Number(job.created)+Number(again.created),1);
  const rows=(await db.query('SELECT v.work_order_id,v.assigned_user_id,v.scheduled_start,v.scheduled_end,j.status FROM visits v JOIN work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id WHERE v.company_id=$1',[A])).rows;
  assert.deepEqual(rows,[{work_order_id:job.id,assigned_user_id:U,scheduled_start:start,scheduled_end:end,status:'scheduled'}]);
  assert.equal(await scope(B,c=>createJobWithBookingVisit(c,B,quote,'Clean')),null);
  const movedStart=new Date('2027-01-02T02:00:00Z'),movedEnd=new Date('2027-01-02T03:30:00Z');
  const move=c=>c.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2",[A,booking,movedStart,movedEnd]);
  const cancel=c=>c.query("UPDATE chatbot_appointments SET status='cancelled',cancelled_by='customer',cancelled_at=now(),version=version+1 WHERE company_id=$1 AND id=$2",[A,booking]);
  const current=async()=>(await db.query(`SELECT b.status AS booking_status,b.starts_at,b.ends_at,b.cancelled_by,
    v.status AS visit_status,v.scheduled_start,v.scheduled_end,q.booking_starts_at,q.booking_ends_at,q.booking_version
    FROM chatbot_appointments b JOIN estimates q ON q.company_id=b.company_id AND q.booking_id=b.id
    JOIN visits v ON v.company_id=q.company_id AND v.id=q.booking_visit_id WHERE b.id=$1`,[booking])).rows[0];
  const original=await current();
  assert.equal((await scope(B,move)).rowCount,0);
  assert.deepEqual(await current(),original);
  await assert.rejects(scope(A,async c=>{await move(c);throw Error('rollback booking move');}),/rollback booking move/);
  assert.deepEqual(await current(),original);
  await db.query('BEGIN');
  try {
   await db.query('SELECT id FROM visits WHERE id=$1 FOR UPDATE',[job.visitId]);
   await assert.rejects(scope(A,move),{code:'PZ002'});
  } finally {await db.query('ROLLBACK');}
  assert.deepEqual(await current(),original);
  await scope(A,move);
  const moved=await current();
  assert.deepEqual(moved,{...original,starts_at:movedStart,ends_at:movedEnd,scheduled_start:movedStart,scheduled_end:movedEnd});
  // Even if the job itself hasn't progressed, an arrived sibling means work has started.
  const sibling=(await db.query(`INSERT INTO visits(company_id,work_order_id,assigned_user_id,scheduled_start,scheduled_end)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,[A,job.id,U,start,end])).rows[0].id;
  await db.query("UPDATE visits SET status='arrived',arrived_at=now() WHERE id=$1",[sibling]);
  await assert.rejects(scope(A,c=>c.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2",[A,booking,start,end])),{code:'PZ001'});
  await assert.rejects(scope(A,cancel),{code:'PZ001'});
  assert.deepEqual(await current(),moved);
  await db.query("DELETE FROM visits WHERE id=$1",[sibling]);
  await scope(A,cancel);
  assert.deepEqual(await current(),{...moved,booking_status:'cancelled',visit_status:'cancelled',cancelled_by:'customer'});
  const replay=await scope(A,c=>createJobWithBookingVisit(c,A,quote,'Clean'));
  assert.deepEqual(replay,{id:job.id,visitId:job.visitId,created:false});
  const stale=await createBooking(new Date('2027-01-03T00:00:00Z'),new Date('2027-01-03T01:30:00Z'));
  await scope(A,c=>bindBookingCustomer(c,A,stale,match,U));
  const second=await scope(A,c=>createQuoteForBooking(c,A,stale,input));
  await db.query("UPDATE estimates SET status='sent',sent_at=now() WHERE id=$1",[second.quote.id]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[second.quote.id]);
  await db.query("UPDATE chatbot_appointments SET version=version+1 WHERE id=$1",[stale]);
  await assert.rejects(scope(A,c=>createJobWithBookingVisit(c,A,second.quote.id,'Stale')),/reconciliation/);
  // A new send/approval cannot rely on a stale snapshot; historical approval stays intact.
  await assert.rejects(scope(A,c=>lockQuoteForTransition(c,A,second.quote.id,'sent')),/reconciliation/);
  assert.equal((await scope(A,c=>lockQuoteForTransition(c,A,second.quote.id,'approved'))).status,'approved');
  assert.equal(await scope(B,c=>lockQuoteForTransition(c,B,second.quote.id,'approved')),null);
  const preview=await scope(A,c=>inspectBookingQuoteReissue(c,A,second.quote.id));
  assert.equal(preview.eligible,true);assert.equal(preview.bookingVersion,2);
  assert.equal(await scope(B,c=>inspectBookingQuoteReissue(c,B,second.quote.id)),null);
  assert.equal(await scope(B,c=>reissueBookingQuote(c,B,second.quote.id,2)),null);
  await assert.rejects(scope(A,c=>reissueBookingQuote(c,A,second.quote.id,3)),/reconciliation/);
  await assert.rejects(scope(A,async c=>{await reissueBookingQuote(c,A,second.quote.id,2);throw Error('rollback successor');}),/rollback successor/);
  const [successor,same]=await Promise.all([scope(A,c=>reissueBookingQuote(c,A,second.quote.id,2)),scope(A,c=>reissueBookingQuote(c,A,second.quote.id,2))]);
  assert.equal(successor.quote.id,same.quote.id);assert.equal(Number(successor.created)+Number(same.created),1);
  assert.equal(successor.quote.supersedesQuoteId,second.quote.id);assert.equal(successor.quote.status,'draft');
  assert.equal((await db.query('SELECT status FROM estimates WHERE id=$1',[second.quote.id])).rows[0].status,'approved');
  await assert.rejects(scope(A,c=>createJobWithBookingVisit(c,A,second.quote.id,'Stale')),/reconciliation/);
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[successor.quote.id]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[successor.quote.id]);
  // Non-HTTP writers cannot create a new job for the stale predecessor.
  await assert.rejects(scope(A,c=>createJobFromApprovedQuote(c,A,second.quote.id,'Bypass stale predecessor')),{code:'23514'});
  const successorJob=await scope(A,c=>createJobWithBookingVisit(c,A,successor.quote.id,'New approval'));
  assert.ok(successorJob.created);
  // Replaying 0054 and 0072 with actual successor history must preserve data.
  await db.query(readMigration('0054_booking_quote_link'));await db.query(readMigration('0072_booking_quote_reissue'));
  await assert.rejects(db.query(readMigration('0072_booking_quote_reissue','down')),/preserve business history/);await db.query('ROLLBACK');
  assert.equal((await scope(A,c=>reissueBookingQuote(c,A,second.quote.id,2))).quote.id,successor.quote.id);
  // The reinstalled sync trigger finds the successor's linked job, not the earlier quote.
  const sStart=new Date('2027-01-03T02:00:00Z'),sEnd=new Date('2027-01-03T03:30:00Z');
  await scope(A,c=>c.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2",[A,stale,sStart,sEnd]));
  const successorVisit=(await db.query('SELECT scheduled_start,scheduled_end FROM visits WHERE id=$1',[successorJob.visitId])).rows[0];
  assert.deepEqual(successorVisit,{scheduled_start:sStart,scheduled_end:sEnd});
  assert.equal((await scope(A,c=>inspectBookingQuoteReissue(c,A,successor.quote.id))).eligible,false);
  await assert.rejects(scope(A,c=>reissueBookingQuote(c,A,successor.quote.id,3)),/reconciliation/);
  const pendingBooking=await createBooking(new Date('2027-01-05T00:00:00Z'),new Date('2027-01-05T01:30:00Z'));
  await scope(A,c=>bindBookingCustomer(c,A,pendingBooking,match,U));
  const pending=await scope(A,c=>createQuoteForBooking(c,A,pendingBooking,input));
  assert.equal((await scope(A,c=>lockQuoteForTransition(c,A,pending.quote.id,'sent'))).status,'draft');
  await db.query("UPDATE estimates SET status='sent',sent_at=now() WHERE id=$1",[pending.quote.id]);
  await db.query("UPDATE chatbot_appointments SET version=version+1 WHERE id=$1",[pendingBooking]);
  await assert.rejects(scope(A,c=>lockQuoteForTransition(c,A,pending.quote.id,'approved')),/reconciliation/);
  assert.equal((await scope(A,c=>lockQuoteForTransition(c,A,pending.quote.id,'declined'))).status,'sent');
  const wrongPrice=await createBooking(new Date('2027-01-04T00:00:00Z'),new Date('2027-01-04T01:30:00Z'),16000);
  await scope(A,c=>bindBookingCustomer(c,A,wrongPrice,match,U));
  await assert.rejects(scope(A,c=>createQuoteForBooking(c,A,wrongPrice,input)),/reconciliation/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM estimates WHERE company_id=$1',[A])).rows[0].n,4);
  // New independent AFTER guard survives the earlier historical 0054/0072 replay.
  // A legitimate connected-style booking has no assigned appointment staff;
  // its linked visit can be assigned separately by a native operator.
  const allHours=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(day=>[day,{enabled:true,start:'00:00',end:'23:59'}]));
  const secondCalendar=(await db.query("INSERT INTO chatbot_booking_calendars(company_id,name,timezone,availability) VALUES($1,'Other','UTC',$2) RETURNING id",[A,JSON.stringify(allHours)])).rows[0].id;
  const uStart=new Date('2027-01-06T00:00:00Z'),uEnd=new Date('2027-01-06T01:30:00Z');
  const unassigned=await createBooking(uStart,uEnd,15000,null,secondCalendar);
  await scope(A,c=>bindBookingCustomer(c,A,unassigned,match,U));
  const uQuote=await scope(A,c=>createQuoteForBooking(c,A,unassigned,input));
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[uQuote.quote.id]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[uQuote.quote.id]);
  const uJob=await scope(A,c=>createJobWithBookingVisit(c,A,uQuote.quote.id,'Unassigned connected'));
  const linked=async()=>(await db.query(`SELECT b.version,b.starts_at,b.ends_at,b.staff_user_id,v.assigned_user_id,v.scheduled_start,v.scheduled_end,q.booking_starts_at,q.booking_ends_at
    FROM chatbot_appointments b JOIN estimates q ON q.company_id=b.company_id AND q.booking_id=b.id AND q.work_order_id IS NOT NULL
    JOIN visits v ON v.company_id=q.company_id AND v.id=q.booking_visit_id WHERE b.id=$1`,[unassigned])).rows[0];
  assert.deepEqual(await linked(),{version:1,starts_at:uStart,ends_at:uEnd,staff_user_id:null,assigned_user_id:null,scheduled_start:uStart,scheduled_end:uEnd,booking_starts_at:uStart,booking_ends_at:uEnd});
  await scope(A,c=>assignJobVisit(c,A,uJob.id,uJob.visitId,U));
  const beforeStaffedMove=await linked();
  assert.equal(beforeStaffedMove.assigned_user_id,U);
  // Existing successor's visit is assigned to U on another calendar, with sStart/sEnd.
  const conflictMove=c=>c.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2 AND version=1",[A,unassigned,sStart,sEnd]);
  await assert.rejects(scope(A,conflictMove),{code:'PZ001'});
  assert.deepEqual(await linked(),beforeStaffedMove);
  const repeatKey='fixture-move-same-key';
  const canonicalMove=expectedVersion=>drizzle(pool).transaction(async tx=>{
   await tx.execute(sql.raw('SET LOCAL ROLE desk_app'));
   await tx.execute(sql`SELECT set_config('app.company_id',${A},true)`);
   const clock=()=>new Date('2026-12-25T00:00:00Z');
   const canonical=createBookingService({storage:createDrizzleBookingStorage({db:tx,now:clock}),enabled:true,now:clock,events:{emit:async()=>{}},bridgeEvent:()=>{}});
   return canonical.reschedule(A,unassigned,{starts_at:sStart.toISOString(),ends_at:sEnd.toISOString()},{expectedVersion,idempotencyKey:repeatKey,actor:'user:'+U});
  });
  const receiptCount=async()=>(await db.query('SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE company_id=$1 AND idempotency_key=$2',[A,repeatKey])).rows[0].n;
  await assert.rejects(canonicalMove(1),error=>error?.status===409&&/Staff must review/.test(error.message));
  assert.equal(await receiptCount(),0);
  assert.deepEqual(await linked(),beforeStaffedMove);

  // Contention on the exact canonical staff assignment advisory key is an immediate busy refusal.
  const blocker=await pool.connect();
  try{
   await blocker.query('BEGIN');
   await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[A+':visit-assignment:'+U]);
   await assert.rejects(scope(A,conflictMove),{code:'PZ002'});
   assert.deepEqual(await linked(),beforeStaffedMove);
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  // A stale snapshot cannot prove absence even for an otherwise adjacent, free target.
  const adjacentStart=sEnd,adjacentEnd=new Date(sEnd.getTime()+90*60000);
  const adjacentMove=c=>c.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2 AND version=1",[A,unassigned,adjacentStart,adjacentEnd]);
  const repeat=await pool.connect();
  try{
   await repeat.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
   await repeat.query('SET LOCAL ROLE desk_app');
   await repeat.query("SELECT set_config('app.company_id',$1,true)",[A]);
   await assert.rejects(adjacentMove(repeat),{code:'PZ001'});
  }finally{await repeat.query('ROLLBACK');repeat.release();}
  assert.deepEqual(await linked(),beforeStaffedMove);
  // The adjacent interval is legal in READ COMMITTED. Roll back the control so
  // the original failed canonical request still has the identical expected version.
  await assert.rejects(scope(A,async c=>{
   assert.equal((await adjacentMove(c)).rowCount,1);
   const times=(await c.query('SELECT scheduled_start,scheduled_end FROM visits WHERE company_id=$1 AND id=$2',[A,uJob.visitId])).rows[0];
   assert.deepEqual(times,{scheduled_start:adjacentStart,scheduled_end:adjacentEnd});
   throw Error('adjacent control rollback');
  }),/adjacent control rollback/);
  assert.deepEqual(await linked(),beforeStaffedMove);
  // Cancel the competing booking through the existing sync path; both its booking and visit must cancel.
  await scope(A,c=>c.query("UPDATE chatbot_appointments SET status='cancelled',cancelled_by='owner',cancelled_at=now(),version=version+1 WHERE company_id=$1 AND id=$2",[A,stale]));
  assert.equal((await db.query('SELECT status FROM chatbot_appointments WHERE id=$1',[stale])).rows[0].status,'cancelled');
  assert.equal((await db.query('SELECT status FROM visits WHERE id=$1',[successorJob.visitId])).rows[0].status,'cancelled');
  const canonicalReceipt=await canonicalMove(1);
  assert.equal(canonicalReceipt.id,unassigned);
  assert.equal(canonicalReceipt.version,2);
  assert.equal(await receiptCount(),1);
  assert.deepEqual(await linked(),{...beforeStaffedMove,version:2,starts_at:sStart,ends_at:sEnd,scheduled_start:sStart,scheduled_end:sEnd});
  // Reverse race: the moved appointment holds the real staff advisory lock first.
  // A distinct job's assignment must wait, then see the committed move and reject.
  const raceStart=new Date('2027-01-07T02:00:00Z'),raceEnd=new Date('2027-01-07T03:30:00Z');
  const otherJob=(await db.query("INSERT INTO work_orders(company_id,client_id,title) VALUES($1,$2,'Overlap race fixture') RETURNING id",[A,customer])).rows[0].id;
  const otherVisit=await scope(A,c=>createJobVisit(c,A,otherJob,raceStart,raceEnd));
  const mover=await pool.connect();let committed=false;let assignment;
  try{
   await mover.query('BEGIN');await mover.query('SET LOCAL ROLE desk_app');
   await mover.query("SELECT set_config('app.company_id',$1,true)",[A]);
   const moverPid=(await mover.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   assert.equal((await mover.query("UPDATE chatbot_appointments SET starts_at=$3,ends_at=$4,blocked_range=tstzrange($3,$4,'[)'),version=version+1 WHERE company_id=$1 AND id=$2 AND version=2",[A,unassigned,raceStart,raceEnd])).rowCount,1);
   let resolvePid;const pidReady=new Promise(resolve=>{resolvePid=resolve;});
   assignment=scope(A,async c=>{
    resolvePid((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    return assignJobVisit(c,A,otherJob,otherVisit.id,U);
   }).then(value=>({value}),error=>({error}));
   let pidTimer;
   const assignmentPid=await Promise.race([pidReady,new Promise((_,reject)=>{pidTimer=setTimeout(()=>reject(Error('assignment connection did not start')),3000);})]).finally(()=>clearTimeout(pidTimer));
   let blocked=false;
   for(let i=0;i<100&&!blocked;i++){
    blocked=(await db.query('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',[moverPid,assignmentPid])).rows[0].blocked;
    if(!blocked)await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.equal(blocked,true,'actual assignment must wait for the move staff advisory lock');
   await mover.query('COMMIT');committed=true;
   const outcome=await assignment;
   assert.match(outcome.error?.message??'',/Staff already assigned to overlapping visit/);
   assert.equal((await db.query('SELECT assigned_user_id FROM visits WHERE id=$1',[otherVisit.id])).rows[0].assigned_user_id,null);
   const raceMoved=await linked();assert.equal(raceMoved.version,3);assert.deepEqual([raceMoved.scheduled_start,raceMoved.scheduled_end],[raceStart,raceEnd]);
  }finally{
   if(!committed)await mover.query('ROLLBACK');
   mover.release();if(assignment)await assignment;
  }


  const mkLinked=async(day,staff=null)=>{
   const at=new Date(`2027-01-${day}T02:00:00Z`),until=new Date(at.getTime()+90*60000);
   const id=await createBooking(at,until,15000,staff,secondCalendar);
   await scope(A,c=>bindBookingCustomer(c,A,id,match,U));
   const q=(await scope(A,c=>createQuoteForBooking(c,A,id,input))).quote.id;
   await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
   await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
   const handoff=await scope(A,c=>createJobWithBookingVisit(c,A,q,'Cancel authority fixture'));
   return {booking:id,quote:q,job:handoff.id,visit:handoff.visitId};
  };
  const cancelState=async f=>(await db.query(`SELECT b.status AS booking_status,b.version,b.cancelled_by,b.starts_at,b.ends_at,v.status AS visit_status,v.arrived_at,v.completed_at,q.booking_visit_id,q.booking_version,j.status AS job_status FROM chatbot_appointments b JOIN estimates q ON q.company_id=b.company_id AND q.booking_id=b.id JOIN visits v ON v.company_id=q.company_id AND v.id=q.booking_visit_id JOIN work_orders j ON j.company_id=q.company_id AND j.id=q.work_order_id WHERE b.company_id=$1 AND b.id=$2 AND q.id=$3`,[A,f.booking,f.quote])).rows[0];
  const rawCancel=(c,f)=>c.query("UPDATE visits SET status='cancelled' WHERE company_id=$1 AND work_order_id=$2 AND id=$3",[A,f.job,f.visit]);
  const nativeCancel=(c,f)=>changeJobVisit(c,A,f.job,f.visit,'cancelled');
  const guarded={code:'23514',message:'Cancel the linked booking first'};
  const canonicalCancel=(f,key,version=1,onPid)=>drizzle(pool).transaction(async tx=>{
   await tx.execute(sql.raw('SET LOCAL ROLE desk_app'));
   await tx.execute(sql`SELECT set_config('app.company_id',${A},true)`);
   await tx.execute(sql.raw("SET LOCAL statement_timeout='10s'"));
   if(onPid)onPid((await tx.execute(sql.raw('SELECT pg_backend_pid() AS pid'))).rows[0].pid);
   const clock=()=>new Date('2026-12-25T00:00:00Z');
   const svc=createBookingService({storage:createDrizzleBookingStorage({db:tx,now:clock}),enabled:true,now:clock,events:{emit:async()=>{}},bridgeEvent:()=>{}});
   return svc.cancel(A,f.booking,'Synthetic cancel',{by:'owner',expectedVersion:version,idempotencyKey:key,actor:'user:'+U});
  });
  const counts=async key=>(await db.query('SELECT count(*)::int AS n FROM chatbot_booking_requests WHERE company_id=$1 AND idempotency_key=$2',[A,key])).rows[0].n;
  const historical=await mkLinked('08');
  assert.equal((await scope(A,c=>rawCancel(c,historical))).rowCount,1);
  const stranded=await cancelState(historical);
  assert.deepEqual([stranded.booking_status,stranded.visit_status],['confirmed','cancelled']);
  for(const dir of [undefined,'down',undefined])await db.query(readMigration('0103_booking_linked_visit_cancel_authority',dir));
  assert.deepEqual(await cancelState(historical),stranded);
  await assert.rejects(canonicalCancel(historical,'cancel-historical'),e=>e?.status===409&&/Staff must review/.test(e.message));
  assert.equal(await counts('cancel-historical'),0);assert.deepEqual(await cancelState(historical),stranded);
  const fresh=await mkLinked('09'),initial=await cancelState(fresh);
  await assert.rejects(scope(A,c=>rawCancel(c,fresh)),guarded);
  await assert.rejects(scope(A,c=>nativeCancel(c,fresh)),guarded);
  assert.equal((await scope(B,c=>rawCancel(c,fresh))).rowCount,0);
  assert.equal(await scope(B,c=>changeJobVisit(c,B,fresh.job,fresh.visit,'cancelled')),null);
  assert.deepEqual(await cancelState(fresh),initial);
  await assert.rejects(canonicalCancel(fresh,'cancel-stale',2),e=>e?.status===409);
  assert.equal(await counts('cancel-stale'),0);
  const receipt=await canonicalCancel(fresh,'cancel-fresh');
  assert.deepEqual([receipt.id,receipt.status,receipt.version],[fresh.booking,'cancelled',2]);
  assert.equal(await counts('cancel-fresh'),1);
  const final=await cancelState(fresh);
  assert.deepEqual(final,{...initial,booking_status:'cancelled',version:2,cancelled_by:'owner',visit_status:'cancelled'});
  const replayCancel=await canonicalCancel(fresh,'cancel-fresh');
  assert.deepEqual([replayCancel.id,replayCancel.version],[fresh.booking,2]);assert.equal(await counts('cancel-fresh'),1);assert.deepEqual(await cancelState(fresh),final);
  const afterStart=await mkLinked('10',U);
  await scope(A,c=>changeJobVisit(c,A,afterStart.job,afterStart.visit,'arrived'));
  const arrived=await cancelState(afterStart);assert.ok(arrived.arrived_at);
  await scope(A,c=>nativeCancel(c,afterStart));
  const revoked=await cancelState(afterStart);assert.deepEqual(revoked,{...arrived,visit_status:'cancelled'});
  await assert.rejects(canonicalCancel(afterStart,'cancel-after-start'),e=>e?.status===409&&/Staff must review/.test(e.message));
  assert.equal(await counts('cancel-after-start'),0);assert.deepEqual(await cancelState(afterStart),revoked);
  const siblingCase=await mkLinked('11');
  const siblingVisit=await scope(A,c=>createJobVisit(c,A,siblingCase.job,new Date('2027-01-11T05:00:00Z'),new Date('2027-01-11T06:30:00Z')));
  await scope(A,c=>assignJobVisit(c,A,siblingCase.job,siblingVisit.id,U));
  await scope(A,c=>changeJobVisit(c,A,siblingCase.job,siblingVisit.id,'arrived'));
  const beforeSibling=await cancelState(siblingCase);
  await scope(A,c=>nativeCancel(c,siblingCase));
  assert.deepEqual(await cancelState(siblingCase),{...beforeSibling,visit_status:'cancelled'});
  await assert.rejects(canonicalCancel(siblingCase,'cancel-sibling-started'),e=>e?.status===409&&/Staff must review/.test(e.message));
  assert.equal(await counts('cancel-sibling-started'),0);

  const nativeFirst=await mkLinked('12'),nativeBefore=await cancelState(nativeFirst);
  const lockNative=await pool.connect();let inNative=false,waitingCancel;
  try{
   await lockNative.query('BEGIN');inNative=true;
   await lockNative.query('SET LOCAL ROLE desk_app');
   await lockNative.query("SELECT set_config('app.company_id',$1,true)",[A]);
   await lockNative.query("SET LOCAL statement_timeout='10s'");
   const pid=(await lockNative.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   await lockNative.query('SELECT id FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE',[A,nativeFirst.job]);
   let resolvePid;const pidReady=new Promise(resolve=>{resolvePid=resolve;});
   waitingCancel=canonicalCancel(nativeFirst,'cancel-native-first',1,resolvePid).then(value=>({value}),error=>({error}));
   let timer;const otherPid=await Promise.race([pidReady,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('canonical cancellation did not start')),3000);})]).finally(()=>clearTimeout(timer));
   let waiter=false;
   for(let i=0;i<100&&!waiter;i++){
    waiter=(await db.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS waiting',[pid,otherPid])).rows[0].waiting;
    if(!waiter)await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.equal(waiter,true,'canonical cancellation waits for native parent lock');
   await assert.rejects(nativeCancel(lockNative,nativeFirst),guarded);
   await lockNative.query('ROLLBACK');inNative=false;
   const outcome=await waitingCancel;assert.equal(outcome.error,undefined);assert.equal(outcome.value?.version,2);
   assert.deepEqual(await cancelState(nativeFirst),{...nativeBefore,booking_status:'cancelled',version:2,cancelled_by:'owner',visit_status:'cancelled'});
   assert.equal(await counts('cancel-native-first'),1);
  }finally{if(inNative)await lockNative.query('ROLLBACK');lockNative.release();if(waitingCancel)await waitingCancel;}
  const visitFirst=await mkLinked('13'),visitBefore=await cancelState(visitFirst);
  const lockVisitOnly=await pool.connect();
  try{
   await lockVisitOnly.query('BEGIN');await lockVisitOnly.query('SET LOCAL ROLE desk_app');
   await lockVisitOnly.query("SELECT set_config('app.company_id',$1,true)",[A]);
   await lockVisitOnly.query("SET LOCAL statement_timeout='10s'");
   await lockVisitOnly.query('SELECT id FROM visits WHERE company_id=$1 AND id=$2 FOR UPDATE',[A,visitFirst.visit]);
   await assert.rejects(canonicalCancel(visitFirst,'cancel-visit-first'),e=>e?.status===409&&/linked visit is being updated/i.test(e.message));
   assert.equal(await counts('cancel-visit-first'),0);assert.deepEqual(await cancelState(visitFirst),visitBefore);
   await assert.rejects(rawCancel(lockVisitOnly,visitFirst),guarded);
  }finally{await lockVisitOnly.query('ROLLBACK');lockVisitOnly.release();}
  assert.deepEqual(await cancelState(visitFirst),visitBefore);
  const recovered=await canonicalCancel(visitFirst,'cancel-visit-first');assert.equal(recovered.version,2);
  assert.equal(await counts('cancel-visit-first'),1);
  assert.deepEqual(await cancelState(visitFirst),{...visitBefore,booking_status:'cancelled',version:2,cancelled_by:'owner',visit_status:'cancelled'});

  // Canonical cross-lane replay: real desk_app writers, no v1 route mounted.
  const {validateAppointmentInput,validateRescheduleInput}=await import('../../server/modules/chatbot/bookings/validation.ts');
  const {requestFingerprint}=await import('../../server/modules/chatbot/bookings/idempotency.ts');
  const lane=work=>drizzle(pool).transaction(async tx=>{
   await tx.execute(sql.raw('SET LOCAL ROLE desk_app'));
   await tx.execute(sql`SELECT set_config('app.company_id',${A},true)`);
   await tx.execute(sql.raw("SET LOCAL statement_timeout='10s'"));
   const session=(await tx.execute(sql.raw("SELECT current_user AS role,current_setting('app.company_id') AS tenant,pg_backend_pid() AS pid"))).rows[0];
   assert.equal(session.role,'desk_app');assert.equal(session.tenant,A);
   const clock=()=>new Date('2026-12-25T00:00:00Z');
   const storage=createDrizzleBookingStorage({db:tx,now:clock});
   const service=createBookingService({storage,enabled:true,now:clock,events:{emit:async()=>{}},bridgeEvent:()=>{}});
   return work({storage,service,pid:session.pid});
  });
  const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
  const bounded=(promise,label,ms=3000)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),ms);})]).finally(()=>clearTimeout(timer));};
  const settled=promise=>promise.then(value=>({value}),error=>({error}));
  const actualCrossLane=async(operation,opts,request,screenWrite,contendingWrite)=>{
   const expectedHash=requestFingerprint(A,operation,opts.actor,request);
   const screenReady=deferred(),release=deferred(),waiterReady=deferred();let waiter;
   const screen=settled(lane(async({storage,service,pid})=>{
    const staged=await screenWrite(service);
    const ledger=await storage.findBookingRequest(A,operation,opts.actor,opts.idempotencyKey);
    assert.equal(ledger?.appointmentId,staged.first.id);
    assert.equal(ledger?.requestHash,expectedHash);
    screenReady.resolve(pid);
    await bounded(release.promise,'screen commit release timeout',15000);
    return staged;
   }));
   try{
    const screenPid=await bounded(screenReady.promise,'screen writer did not stage');
    waiter=settled(lane(async({storage,service,pid})=>{
     // The same company/operation/actor/key lookup misses while screen holds its receipt uncommitted.
     assert.equal(await storage.findBookingRequest(A,operation,opts.actor,opts.idempotencyKey),null);
     waiterReady.resolve(pid);
     const record=await contendingWrite(service);
     const ledger=await storage.findBookingRequest(A,operation,opts.actor,opts.idempotencyKey);
     assert.equal(ledger?.appointmentId,record.id);
     assert.equal(ledger?.requestHash,expectedHash);
     return record;
    }));
    const waiterPid=await bounded(waiterReady.promise,'second writer did not start');
    let blocked=false;
    for(let i=0;i<100&&!blocked;i++){
     blocked=(await db.query("SELECT $1::int=ANY(pg_blocking_pids($2::int)) AND EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$2 AND wait_event_type='Lock' AND query ILIKE '%chatbot_booking_calendars%') AS blocked",[screenPid,waiterPid])).rows[0].blocked;
     if(!blocked)await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(blocked,true,'second actual canonical writer must wait on the first calendar lock');
    release.resolve();
    const a=await screen,b=await waiter;
    if(a.error)throw a.error;if(b.error)throw b.error;
    return {first:a.value.first,later:a.value.later,replayed:b.value};
   }finally{release.resolve();await screen;if(waiter)await waiter;}
  };
  const target=(day,h)=>{const start=new Date(`2027-01-${day}T${h}:00:00Z`);return {starts_at:start.toISOString(),ends_at:new Date(start.getTime()+90*60000).toISOString()};};
  const createTimes=target('15','02'),createLater=target('15','04');
  const createInput={calendar_id:secondCalendar,customer_name:'Synthetic cross-lane',customer_email:'synthetic@example.invalid',service_id:service,...createTimes};
  const createOpts={idempotencyKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',actor:'user:'+U};
  const createRequest={status:'confirmed',value:validateAppointmentInput(createInput,null)};
  const createRace=await actualCrossLane('create',createOpts,createRequest,async svc=>{
   const first=await svc.book(A,createInput,createOpts);assert.equal(first.version,1);
   const later=await svc.reschedule(A,first.id,createLater,{expectedVersion:1,idempotencyKey:'screen-create-move-key',actor:createOpts.actor});assert.equal(later.version,2);
   return {first,later};
  },svc=>svc.book(A,createInput,createOpts));
  const exactCreate=r=>r.companyId===A&&r.calendarId===secondCalendar&&r.version===1&&r.status==='confirmed'&&r.startsAt.toISOString()===createTimes.starts_at&&r.endsAt.toISOString()===createTimes.ends_at;
  assert.equal(exactCreate(createRace.first),true);assert.equal(exactCreate(createRace.replayed),false);
  assert.deepEqual([createRace.replayed.id,createRace.replayed.version,createRace.replayed.startsAt.toISOString()],[createRace.first.id,2,createLater.starts_at]);
  assert.equal(await counts(createOpts.idempotencyKey),1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE company_id=$1 AND calendar_id=$2 AND starts_at=$3',[A,secondCalendar,createTimes.starts_at])).rows[0].n,0);
  const moveFixture=await mkLinked('14');
  await scope(A,c=>assignJobVisit(c,A,moveFixture.job,moveFixture.visit,U));
  const moveStart=target('14','04'),moveLater=target('14','06');
  const moveOpts={idempotencyKey:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',actor:'user:'+U,expectedVersion:1};
  const moveRequest={appointmentId:moveFixture.booking,body:validateRescheduleInput(moveStart),expectedVersion:1};
  const moveRace=await actualCrossLane('reschedule',moveOpts,moveRequest,async svc=>{
   const first=await svc.reschedule(A,moveFixture.booking,moveStart,moveOpts);assert.equal(first.version,2);
   const later=await svc.reschedule(A,moveFixture.booking,moveLater,{expectedVersion:2,idempotencyKey:'screen-second-move-key',actor:moveOpts.actor});assert.equal(later.version,3);
   return {first,later};
  },svc=>svc.reschedule(A,moveFixture.booking,moveStart,moveOpts));
  const exactMove=r=>r.companyId===A&&r.id===moveFixture.booking&&r.version===2&&r.status==='confirmed'&&r.startsAt.toISOString()===moveStart.starts_at&&r.endsAt.toISOString()===moveStart.ends_at;
  assert.equal(exactMove(moveRace.first),true);assert.equal(exactMove(moveRace.replayed),false);
  assert.deepEqual([moveRace.replayed.id,moveRace.replayed.version,moveRace.replayed.startsAt.toISOString()],[moveFixture.booking,3,moveLater.starts_at]);
  assert.equal(await counts(moveOpts.idempotencyKey),1);
  const movedVisit=(await db.query('SELECT assigned_user_id,scheduled_start,scheduled_end,status FROM visits WHERE company_id=$1 AND id=$2',[A,moveFixture.visit])).rows[0];
  assert.deepEqual(movedVisit,{assigned_user_id:U,scheduled_start:new Date(moveLater.starts_at),scheduled_end:new Date(moveLater.ends_at),status:'scheduled'});
  const priorCancel=await cancelState(moveFixture);
  await assert.rejects(scope(A,c=>rawCancel(c,moveFixture)),guarded);
  await assert.rejects(scope(A,c=>nativeCancel(c,moveFixture)),guarded);
  assert.deepEqual(await cancelState(moveFixture),priorCancel);
  const cancelRace=await canonicalCancel(moveFixture,'cross-lane-final-cancel',3);
  assert.equal(cancelRace.version,4);assert.equal(await counts('cross-lane-final-cancel'),1);
  assert.deepEqual(await cancelState(moveFixture),{...priorCancel,booking_status:'cancelled',version:4,cancelled_by:'owner',visit_status:'cancelled'});

  await assert.rejects(db.query(readMigration('0054_booking_quote_link','down')),/preserve business history/);
  await db.query('ROLLBACK'); // failed down migration opened its own transaction
  assert.equal((await db.query('SELECT booking_visit_id FROM estimates WHERE id=$1',[quote])).rows[0].booking_visit_id,job.visitId);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
