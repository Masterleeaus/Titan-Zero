import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {bindBookingCustomer,createQuoteForBooking,createJobWithBookingVisit,lockQuoteForTransition,inspectBookingQuoteReissue,reissueBookingQuote} from '../../server/modules/business/booking-quote-store.mjs';
import {createJobFromApprovedQuote} from '../../server/modules/business/quote-job-store.mjs';
import {assignJobVisit,createJobVisit} from '../../server/modules/business/job-visit-store.mjs';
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


  await assert.rejects(db.query(readMigration('0054_booking_quote_link','down')),/preserve business history/);
  await db.query('ROLLBACK'); // failed down migration opened its own transaction
  assert.equal((await db.query('SELECT booking_visit_id FROM estimates WHERE id=$1',[quote])).rows[0].booking_visit_id,job.visitId);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
