import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import express from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import { prepareTenantPostgres } from '../../scripts/tenant-postgres-prepare.mjs';
import { createScratchDatabase, enabled, readMigration } from './support/tenancy-migration-chain.mjs';
import { registerSignedFrontDeskBookingRoute, TZFD_BOOKING_PATH, bookingConnectionAllowed } from '../../server/infrastructure/front-desk/booking-transaction.ts';
import {registerBookingCatalogueRoute,TZFD_BOOKING_CATALOGUE_PATH,BOOKING_CATALOGUE_CONTRACT,TZFD_BOOKING_AVAILABILITY_PATH,BOOKING_AVAILABILITY_CONTRACT} from '../../server/infrastructure/front-desk/booking-catalogue.ts';
import { BOOKING_CONTRACT, BOOKING_AUDIENCE } from '../../server/infrastructure/front-desk/booking-contract.ts';
import { sign } from '../../server/infrastructure/front-desk/contract.ts';
import { createBookingService } from '../../server/modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createBookingSiteGrantStore } from '../../server/infrastructure/front-desk/booking-grant-store.ts';
import { registerBookingSiteGrantRoutes } from '../../server/routes/core/front-desk-booking-grant-routes.ts';
import { requireCompanyScope } from '../../server/middleware/company-scope.ts';
import { customerAccess } from '../../server/routes/core/customer-access.ts';
import { insertUsers } from './tenant-postgres-support.mjs';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const C='33333333-3333-4333-8333-333333333333',D='44444444-4444-4444-8444-444444444444',E='55555555-5555-4555-8555-555555555555';
const SITE='frontdesk-test-site',OTHER='frontdesk-other-site';
test('booking grant defaults deny and never accepts wildcards or malformed list',()=>{
 assert.equal(bookingConnectionAllowed(C,{}),false);
 assert.equal(bookingConnectionAllowed(C,{TZFD_BOOKING_CONNECTION_IDS:'*'}),false);
 assert.equal(bookingConnectionAllowed(C,{TZFD_BOOKING_CONNECTION_IDS:C+',*'}),false);
 assert.equal(bookingConnectionAllowed(C,{TZFD_BOOKING_CONNECTION_IDS:D}),false);
 assert.equal(bookingConnectionAllowed(C,{TZFD_BOOKING_CONNECTION_IDS:C+','+D}),true);
});

test('mounted signed create: nonce, scoped canonical receipt, rollback, rotation and concurrency',{skip:!enabled},async(t)=>{
 const scratch=await createScratchDatabase();
 const pool=new pg.Pool({connectionString:scratch.url,max:6});
 let server;
 try{
  await prepareTenantPostgres(scratch.url);
  await pool.query(readMigration('0030_tzfd_site_connections'));
  await pool.query(readMigration('0073_tzfd_paid_site_grants'));
  await pool.query(readMigration('0041_company_invitations'));
  await pool.query("CREATE TABLE IF NOT EXISTS audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await pool.query(readMigration('0050_business_api_authority'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants'));
  await insertUsers(pool,[{id:'owner-a'},{id:'admin-a'},{id:'member-a'},{id:'owner-b'}]);
  await pool.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ('owner-a',$1,'owner'),('admin-a',$1,'admin'),('member-a',$1,'member'),('owner-b',$2,'owner')",[A,B]);
  const grants=createBookingSiteGrantStore((co,work)=>withTenant(pool,co,work));
  const grant=async(connection,actor='owner-a')=>{
   const current=await grants.get(A,connection,actor);
   assert.equal(current.allowed,false);
   return grants.set(A,connection,actor,{allowed:true,revision:current.revision});
  };
  await pool.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  const secret=randomBytes(32).toString('hex'),otherSecret=randomBytes(32).toString('hex'),rotated=randomBytes(32).toString('hex');
  const insert=(id,co,site,key)=>pool.query("INSERT INTO tzfd_site_connections(id,company_id,site_id,secret_ciphertext,status,paired_at) VALUES($1,$2,$3,$4,'active',clock_timestamp())",[id,co,site,key]);
  await insert(C,A,SITE,secret);
  await insert(D,B,OTHER,otherSecret);
  // A mere pairing state transition changes only the concurrency token, not explicit grant history.
  await pool.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1",[C]);
  await pool.query("UPDATE tzfd_site_connections SET status='active' WHERE id=$1",[C]);
  assert.equal((await pool.query("SELECT booking_grant_updated_at IS NULL AND booking_grant_revision_at IS NOT NULL AS clean FROM tzfd_site_connections WHERE id=$1",[C])).rows[0].clean,true);
  // Clean rollback/reapply preserves unrelated site rows before any explicit grant exists.
  const beforeRollback=(await pool.query("SELECT id,company_id,site_id,status,paired_at FROM tzfd_site_connections ORDER BY id")).rows;
  await pool.query(readMigration('0089_tzfd_booking_site_grants','down'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants','down'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants'));
  assert.deepEqual((await pool.query("SELECT id,company_id,site_id,status,paired_at FROM tzfd_site_connections ORDER BY id")).rows,beforeRollback);
  const restricted=fn=>withTenant(pool,A,fn,{appRole:'desk_app'});
  await assert.rejects(restricted(db=>db.query("UPDATE public.tzfd_site_connections SET booking_allowed=true,booking_grant_paired_at=paired_at WHERE id=$1",[C])),{code:'42501'});
  await assert.rejects(restricted(db=>db.query("UPDATE public.tzfd_site_connections SET paired_at=clock_timestamp() WHERE id=$1",[C])),{code:'42501'});
  await assert.rejects(restricted(db=>db.query("UPDATE public.tzfd_site_connections SET booking_grant_revision_at=clock_timestamp() WHERE id=$1",[C])),{code:'42501'});
  await assert.rejects(restricted(db=>db.query("INSERT INTO public.tzfd_site_connections(id,company_id,secret_ciphertext,booking_allowed) VALUES($1,$2,'fixture',true)",[randomUUID(),A])),{code:'42501'});
  // Existing tenant-scoped creation/revoke and paid permission writes retain precisely their needed columns.
  const pendingConnection=randomUUID();
  await restricted(db=>db.query("INSERT INTO public.tzfd_site_connections(id,company_id,label,secret_ciphertext,status,created_by) VALUES($1,$2,'fixture','synthetic','pending','owner-a')",[pendingConnection,A]));
  await restricted(db=>db.query("UPDATE public.tzfd_site_connections SET status='revoked',revoked_at=now(),pairing_code_hash=NULL,pairing_expires_at=NULL WHERE id=$1",[pendingConnection]));
  await restricted(db=>db.query("UPDATE public.tzfd_site_connections SET paid_assistant_allowed=true,paid_grant_paired_at=paired_at WHERE id=$1",[C]));


  let now=Date.parse('2027-02-01T00:00:00Z');
  const service=createBookingService({storage:createDrizzleBookingStorage({db:drizzle(pool)}),enabled:true,now:()=>new Date(now)});
  const hours=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d=>[d,{enabled:true,start:'00:00',end:'23:59'}]));
  const calendar=async co=>(await service.createCalendar(co,{name:'Desk',timezone:'UTC',availability:hours,buffer_minutes:0})).id;
  const calA=await calendar(A),calB=await calendar(B);
  const catalogue=async co=>(await pool.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Clean','fixed',12000,'AUD',60) RETURNING id",[co])).rows[0].id;
  const svcA=await catalogue(A),svcB=await catalogue(B);
  const env={CHATBOT_BOOKINGS_ENABLED:'true',TZFD_BOOKING_ENABLED:'true',TZFD_BOOKING_CONNECTION_IDS:C};
  const events=[];
  const app=express();app.use(express.json({verify:(req,res,buf)=>{req.rawBody=buf;}}));
  registerSignedFrontDeskBookingRoute(app,{db:drizzle(pool),decrypt:v=>v,env,clock:()=>now,bridgeEvent:(...args)=>events.push(args),rateLimiter:(req,res,next)=>next()});
  registerBookingCatalogueRoute(app,{db:drizzle(pool),decrypt:v=>v,env,clock:()=>now,rateLimiter:(req,res,next)=>next()});
  registerBookingSiteGrantRoutes(app,{pool,authenticate:(req,res,next)=>{
   const actor=req.get('x-test-actor'),company=req.get('x-test-company');
   if(!actor)return res.sendStatus(401);
   req.userId=actor;req.user={id:actor,companyId:company,role:'admin'};next();
  },companyScope:requireCompanyScope(),requireAdmin:customerAccess(pool,true)});

  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+server.address().port+TZFD_BOOKING_PATH;
  async function manage(method,connection,actor='owner-a',company=A,change){
   const reply=await fetch('http://127.0.0.1:'+server.address().port+'/api/front-desk/connections/'+connection+'/booking-grant',{
    method,headers:{'content-type':'application/json','x-test-actor':actor,'x-test-company':company},
    body:change===undefined?undefined:JSON.stringify(change),
   });
   return {status:reply.status,body:await reply.json()};
  }
  const booking={calendar_id:calA,service_id:svcA,customer_name:'Test customer',customer_email:'test@example.test',starts_at:'2027-02-02T10:00:00Z',ends_at:'2027-02-02T11:00:00Z'};
  const body={contract:BOOKING_CONTRACT,audience:BOOKING_AUDIENCE,site:SITE,idempotency_key:randomUUID(),booking};
  const nonce=()=>randomBytes(16).toString('hex');
  async function call(value=body,{key=secret,site=SITE,n=nonce(),timestamp=Math.floor(now/1000)}={}){
   const raw=JSON.stringify(value);
   const result=await fetch(url,{method:'POST',headers:{'content-type':'application/json','X-TZFD-Site':site,'X-TZFD-Contract':BOOKING_CONTRACT,'X-TZFD-Timestamp':String(timestamp),'X-TZFD-Nonce':n,'X-TZFD-Signature':sign(key,String(timestamp),n,raw)},body:raw});
   const response=await result.text(),data=JSON.parse(response);
   if(result.status===200){
    assert.equal(result.headers.get('x-tzfd-contract'),BOOKING_CONTRACT);
    assert.equal(result.headers.get('x-tzfd-nonce'),n);
    assert.equal(result.headers.get('x-tzfd-signature'),sign(key,result.headers.get('x-tzfd-timestamp'),n,response));
    assert.doesNotMatch(response,/test@example|Test customer|company_id/);
   }
   return {status:result.status,data,n};
  }
  async function listCatalogue({key=secret,site=SITE,n=nonce(),value={contract:BOOKING_CATALOGUE_CONTRACT,audience:'supercharged.booking.catalogue',site}}={}){
   const raw=JSON.stringify(value),timestamp=String(Math.floor(now/1000));
   const reply=await fetch('http://127.0.0.1:'+server.address().port+TZFD_BOOKING_CATALOGUE_PATH,{method:'POST',headers:{'content-type':'application/json','X-TZFD-Site':site,'X-TZFD-Contract':BOOKING_CATALOGUE_CONTRACT,'X-TZFD-Timestamp':timestamp,'X-TZFD-Nonce':n,'X-TZFD-Signature':sign(key,timestamp,n,raw)},body:raw});
   const text=await reply.text();
   if(reply.status===200){assert.equal(reply.headers.get('x-tzfd-contract'),BOOKING_CATALOGUE_CONTRACT);assert.equal(reply.headers.get('x-tzfd-nonce'),n);assert.equal(reply.headers.get('x-tzfd-signature'),sign(key,reply.headers.get('x-tzfd-timestamp'),n,text));}
   return {status:reply.status,data:JSON.parse(text)};
  }
  async function availability(overrides={},n=nonce()){
   const value={contract:BOOKING_AVAILABILITY_CONTRACT,audience:'supercharged.booking.availability',site:SITE,calendar_id:calA,service_id:svcA,from:'2027-02-02T09:00:00Z',to:'2027-02-02T12:00:00Z',...overrides};
   const raw=JSON.stringify(value),timestamp=String(Math.floor(now/1000));
   const reply=await fetch('http://127.0.0.1:'+server.address().port+TZFD_BOOKING_AVAILABILITY_PATH,{method:'POST',headers:{'content-type':'application/json','X-TZFD-Site':SITE,'X-TZFD-Contract':BOOKING_AVAILABILITY_CONTRACT,'X-TZFD-Timestamp':timestamp,'X-TZFD-Nonce':n,'X-TZFD-Signature':sign(secret,timestamp,n,raw)},body:raw});
   const text=await reply.text();
   if(reply.status===200){assert.equal(reply.headers.get('x-tzfd-contract'),BOOKING_AVAILABILITY_CONTRACT);assert.equal(reply.headers.get('x-tzfd-signature'),sign(secret,reply.headers.get('x-tzfd-timestamp'),n,text));assert.doesNotMatch(text,/busy|test@example|Test customer|staff/);}
   return {status:reply.status,data:JSON.parse(text),n};
  }
  const counts=async()=>({
   bookings:(await pool.query('SELECT count(*)::int n FROM chatbot_appointments')).rows[0].n,
   receipts:(await pool.query('SELECT count(*)::int n FROM chatbot_booking_requests')).rows[0].n,
   nonces:(await pool.query('SELECT count(*)::int n FROM tzfd_request_nonces')).rows[0].n
  });
  // Environment allowlist alone cannot authorize; grant is explicit, native, current and audited.
  assert.equal((await call()).status,401);
  assert.equal((await listCatalogue()).status,401);
  assert.equal((await availability()).status,401);
  const initial=await manage('GET',C);
  assert.equal(initial.status,200);assert.equal(initial.body.grant.allowed,false);assert.equal(initial.body.grant.actorId,'owner-a');
  assert.equal((await manage('GET',C,'owner-b',B)).status,404);
  assert.equal((await manage('GET',C,'member-a')).status,403);
  assert.equal((await manage('PUT',C,'member-a',A,{allowed:true,revision:initial.body.grant.revision})).status,403);
  assert.equal((await manage('PUT',C,'owner-a',A,{allowed:true,revision:initial.body.grant.revision,companyId:B})).status,400);
  const configured=await manage('PUT',C,'admin-a',A,{allowed:true,revision:initial.body.grant.revision});
  assert.equal(configured.status,200);assert.equal(configured.body.grant.allowed,true);
  const catalogNonce=nonce();
  assert.equal((await listCatalogue({key:otherSecret})).status,401);
  assert.equal((await listCatalogue({value:{contract:BOOKING_CATALOGUE_CONTRACT,audience:'supercharged.booking.catalogue',site:SITE,company_uuid:B}})).status,400);
  const offered=await listCatalogue({n:catalogNonce});
  assert.equal(offered.status,200);
  assert.equal(offered.data.company_uuid,A);
  assert.deepEqual(offered.data.calendars,[{id:calA,name:'Desk',timezone:'UTC'}]);
  assert.deepEqual(offered.data.services,[{id:svcA,name:'Clean',duration_minutes:60}]);
  assert.equal((await listCatalogue({n:catalogNonce})).status,409);
  assert.equal((await call(body,{n:catalogNonce})).status,409);
  assert.deepEqual(await counts(),{bookings:0,receipts:0,nonces:1});
  await pool.query('DELETE FROM tzfd_request_nonces WHERE site_id=$1 AND nonce=$2',[SITE,catalogNonce]); // isolate later pre-existing count assertions
  assert.equal(configured.body.grant.companyId,A);assert.equal(configured.body.grant.connectionId,C);assert.equal(configured.body.grant.actorId,'admin-a');
  assert.equal((await manage('PUT',C,'owner-a',A,{allowed:false,revision:initial.body.grant.revision})).status,409);
  const audit=(await pool.query("SELECT company_id,user_id,metadata FROM audit_logs WHERE action='front_desk.booking_grant.set'")).rows;
  assert.equal(audit.length,1);assert.equal(audit[0].company_id,A);assert.equal(audit[0].user_id,'admin-a');assert.equal(audit[0].metadata.toAllowed,true);
  // Rollback with recorded permissions must refuse atomically; no rows are lost.
  const rollback=await pool.connect();
  try{await assert.rejects(rollback.query(readMigration('0089_tzfd_booking_site_grants','down')),{code:'55000'});}
  finally{await rollback.query('ROLLBACK');rollback.release();}
  assert.equal((await grants.get(A,C,'owner-a')).allowed,true);
  delete env.TZFD_BOOKING_CONNECTION_IDS;
  assert.equal((await call({...body,site:OTHER},{site:OTHER,key:otherSecret})).status,401);
  env.TZFD_BOOKING_CONNECTION_IDS=C;
  assert.equal((await call(body,{key:otherSecret})).status,401);
  assert.equal((await call(body,{timestamp:Math.floor(now/1000)-301})).status,401);
  assert.equal((await call({...body,audience:'wrong'})).status,400);
  assert.equal((await call({...body,company_id:B})).status,400);
  assert.equal((await call({...body,booking:{...booking,calendar_id:calB}})).status,404);
  assert.equal((await call({...body,booking:{...booking,service_id:svcB}})).status,404);
  assert.deepEqual(await counts(),{bookings:0,receipts:0,nonces:0});assert.equal(events.length,0);
  const free=await availability();assert.equal(free.status,200);assert.ok(free.data.slots.some(s=>s.start==='2027-02-02T10:00:00.000Z'));
  assert.equal((await availability({},free.n)).status,409);
  assert.equal((await availability({calendar_id:calB})).status,404);
  assert.equal((await availability({service_id:svcB})).status,404);
  assert.equal((await availability({to:'2027-02-20T00:00:00Z'})).status,400);
  await pool.query('DELETE FROM tzfd_request_nonces WHERE site_id=$1 AND nonce=$2',[SITE,free.n]);
  const first=await call();assert.equal(first.status,200);assert.equal(first.data.booking.status,'confirmed');
  assert.deepEqual(await counts(),{bookings:1,receipts:1,nonces:1});
  assert.equal(events.length,1);
  const after=await availability();assert.equal(after.status,200);assert.ok(!after.data.slots.some(s=>s.start==='2027-02-02T10:00:00.000Z'));
  await pool.query('DELETE FROM tzfd_request_nonces WHERE site_id=$1 AND nonce=$2',[SITE,after.n]);
  const row=(await pool.query('SELECT company_id,price_cents,currency FROM chatbot_appointments WHERE id=$1',[first.data.booking.id])).rows[0];
  assert.deepEqual(row,{company_id:A,price_cents:12000,currency:'AUD'});
  assert.equal((await call(body,{n:first.n})).status,409);
  assert.equal((await call({...body,booking:{...booking,customer_name:'Changed'}})).status,409);
  const replay=await call();assert.equal(replay.data.booking.id,first.data.booking.id);
  assert.deepEqual(await counts(),{bookings:1,receipts:1,nonces:2});assert.equal(events.length,1);

  // Force failure during the actual canonical ledger write. Booking and nonce must roll back.
  const second={...body,idempotency_key:randomUUID(),booking:{...booking,starts_at:'2027-02-02T12:00:00Z',ends_at:'2027-02-02T13:00:00Z'}};
  await pool.query("CREATE FUNCTION fail_frontdesk_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'receipt failure'; END $$");
  await pool.query("CREATE TRIGGER fail_frontdesk_receipt BEFORE INSERT ON chatbot_booking_requests FOR EACH ROW EXECUTE FUNCTION fail_frontdesk_receipt()");
  const n=nonce();
  assert.equal((await call(second,{n})).status,503);
  assert.deepEqual(await counts(),{bookings:1,receipts:1,nonces:2});assert.equal(events.length,1);
  await pool.query('DROP TRIGGER fail_frontdesk_receipt ON chatbot_booking_requests');
  const parallel=await Promise.all([call(second,{n}),call(second)]);
  assert.ok(parallel.every(x=>x.status===200));
  assert.equal(parallel[0].data.booking.id,parallel[1].data.booking.id);
  assert.deepEqual(await counts(),{bookings:2,receipts:2,nonces:4});assert.equal(events.length,2);

  // Re-pair with a new credential and explicit grant: old key remains site-scoped.
  await pool.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1",[C]);
  assert.equal((await call()).status,401);
  assert.equal((await listCatalogue()).status,401);
  await insert(E,A,SITE,rotated);
  assert.equal((await call(body,{key:rotated})).status,401);
  env.TZFD_BOOKING_CONNECTION_IDS=E;
  assert.equal((await call(body,{key:rotated})).status,401);
  const rotatedGrant=await grant(E);
  assert.equal(rotatedGrant.allowed,true);
  assert.equal((await call()).status,401);
  now=Date.parse('2027-02-03T00:00:00Z');
  const recovered=await call(body,{key:rotated});assert.equal(recovered.status,200);
  assert.equal(recovered.data.booking.id,first.data.booking.id);assert.equal(events.length,2);
  // Re-pair on the same row invalidates a previously true grant, not just new connection IDs.
  await pool.query("UPDATE tzfd_site_connections SET paired_at=paired_at+interval '1 second' WHERE id=$1",[E]);
  assert.equal((await call(body,{key:rotated})).status,401);
  assert.equal((await grants.get(A,E,'owner-a')).allowed,false);
  await assert.rejects(grants.set(A,E,'owner-a',{allowed:true,revision:rotatedGrant.revision}),{code:'40001'});
  const regranted=await grant(E);
  const disabled=await grants.set(A,E,'owner-a',{allowed:false,revision:regranted.revision});
  assert.equal(disabled.allowed,false);
  assert.equal((await call(body,{key:rotated})).status,401);
  const beforeRevoked=await grant(E);
  assert.equal((await call(body,{key:rotated})).data.booking.id,first.data.booking.id);
  await restricted(db=>db.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1",[E]));
  await restricted(db=>db.query("UPDATE tzfd_site_connections SET status='active' WHERE id=$1",[E]));
  const afterReactivated=await grants.get(A,E,'owner-a');
  assert.equal(afterReactivated.allowed,false);
  assert.equal(afterReactivated.pairedAt,beforeRevoked.pairedAt);
  assert.notEqual(afterReactivated.revision,beforeRevoked.revision);
  await assert.rejects(grants.set(A,E,'owner-a',{allowed:true,revision:beforeRevoked.revision}),{code:'40001'});
  assert.equal((await call(body,{key:rotated})).status,401);
  // A previously false preview also becomes stale after another status transition.
  await restricted(db=>db.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1",[E]));
  await restricted(db=>db.query("UPDATE tzfd_site_connections SET status='active' WHERE id=$1",[E]));
  await assert.rejects(grants.set(A,E,'owner-a',{allowed:true,revision:afterReactivated.revision}),{code:'40001'});
  await grant(E);
  // Revoke native human authority and verify access fails even with a stale admin JWT.
  await pool.query("UPDATE user_company_memberships SET role='member' WHERE user_id='admin-a'");
  assert.equal((await manage('GET',E,'admin-a')).status,403);

  assert.equal((await counts()).bookings,2);assert.equal((await counts()).receipts,2);

  // Connected Free promises the catalogue's offered slot length, even for hourly services.
  // A service update races a new stale-slot create against the same scoped source row. Exact receipt replay remains first.
  const hourlyId=(await restricted(async db=>(await db.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Synthetic duration race','hourly',12000,'AUD',60) RETURNING id",[A])).rows[0].id));
  const hourly={...body,idempotency_key:randomUUID(),booking:{...booking,service_id:hourlyId,starts_at:'2027-02-05T10:00:00Z',ends_at:'2027-02-05T11:00:00Z'}};
  const hourlyFirst=await call(hourly,{key:rotated});assert.equal(hourlyFirst.status,200);
  const priced=async id=>(await pool.query('SELECT price_cents, service_version, extract(epoch from ends_at-starts_at)::int elapsed FROM chatbot_appointments WHERE id=$1',[id])).rows[0];
  assert.deepEqual(await priced(hourlyFirst.data.booking.id),{price_cents:12000,service_version:1,elapsed:3600});
  const beforeDurationRace=await counts(),beforeDurationEvents=events.length;
  const staleDuration={...hourly,idempotency_key:randomUUID(),booking:{...hourly.booking,starts_at:'2027-02-05T12:00:00Z',ends_at:'2027-02-05T13:00:00Z'}};
  const writer=await pool.connect();let pendingDuration,updated=false,blocked=false;
  try{
   await writer.query('BEGIN');
   const writerPid=(await writer.query('SELECT pg_backend_pid() pid')).rows[0].pid;
   await writer.query('SET LOCAL ROLE desk_app');
   await writer.query("SELECT set_config('app.company_id',$1,true)",[A]);
   const changed=await writer.query('UPDATE business_services SET duration_minutes=90,rate_cents=15000,version=version+1 WHERE company_id=$1 AND id=$2 AND version=1',[A,hourlyId]);
   assert.equal(changed.rowCount,1);
   pendingDuration=call(staleDuration,{key:rotated});
   void pendingDuration.catch(()=>{});
   // Inspect only the disposable test sessions. The booking must be blocked specifically on its catalogue SHARE read.
   for(let i=0;i<160;i++){
    const observed=await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND $1=ANY(pg_blocking_pids(pid)) AND lower(query) LIKE '%business_services%' AND lower(query) LIKE '%for share%') blocked",[writerPid]);
    if(observed.rows[0].blocked){blocked=true;break;}
    await new Promise(resolve=>setTimeout(resolve,25));
   }
   assert.equal(blocked,true,'signed booking must wait for the scoped catalogue row update');
   await writer.query('COMMIT');updated=true;
  }finally{
   if(!updated)await writer.query('ROLLBACK').catch(()=>{});
   writer.release();
   if(!updated&&pendingDuration)await pendingDuration.catch(()=>{});
  }
  const staleResult=await pendingDuration;assert.equal(staleResult.status,422);assert.equal(staleResult.data.error,'booking_refused');
  assert.deepEqual(await counts(),beforeDurationRace);assert.equal(events.length,beforeDurationEvents);
  const hourlyReplay=await call(hourly,{key:rotated});assert.equal(hourlyReplay.status,200);assert.deepEqual(hourlyReplay.data.booking,hourlyFirst.data.booking);
  const altered=await call({...hourly,booking:{...hourly.booking,ends_at:'2027-02-05T11:30:00Z'}},{key:rotated});assert.equal(altered.status,409);
  assert.deepEqual(await priced(hourlyFirst.data.booking.id),{price_cents:12000,service_version:1,elapsed:3600});
  const freshDuration=await call({...staleDuration,idempotency_key:randomUUID(),booking:{...staleDuration.booking,ends_at:'2027-02-05T13:30:00Z'}},{key:rotated});
  assert.equal(freshDuration.status,200);assert.deepEqual(await priced(freshDuration.data.booking.id),{price_cents:22500,service_version:2,elapsed:5400});
  const afterDurationRace=await counts();assert.equal(afterDurationRace.bookings,beforeDurationRace.bookings+1);assert.equal(afterDurationRace.receipts,beforeDurationRace.receipts+1);assert.equal(events.length,beforeDurationEvents+1);
  t.diagnostic('FRONT_DESK_DURATION_DRIFT_OK: row lock waited for catalogue update; stale new signed create denied, exact receipt retained, current duration accepted');
  env.TZFD_BOOKING_ENABLED='false';
  assert.equal((await call(body,{key:rotated})).status,503);
  assert.equal((await listCatalogue({key:rotated})).status,503);

  // Cross-language wire acceptance. Actual pinned PHP request mapping, HMAC,
  // stable identity and receipt validation meet the real HTTP/PG writer.
  // Only WP options and transport are substituted; no HTTPS staging claim.
  const phpSource=process.env.TZFD_BOOKING_PHP_SOURCE;
  if(!phpSource){
   assert.notEqual(process.env.TZFD_BOOKING_PHP_REQUIRED,'true','CI requires the pinned PHP source');
   t.diagnostic('PHP cross-repository wire not run: supply TZFD_BOOKING_PHP_SOURCE');
  }else{
   env.TZFD_BOOKING_ENABLED='true';
   now=Date.now();
   // Avoid dates occupied by the preceding fixed-clock scenario.
   const day=new Date(Math.max(now,Date.parse('2027-02-04T00:00:00Z'))+2*86400000).toISOString().slice(0,10);
   const fixture=fileURLToPath(new URL('./support/front-desk-php-wire.php',import.meta.url));
   let identity=randomBytes(32).toString('hex');
   const php=async(mode,key=rotated,overrides={})=>{
    const input={url,source:phpSource,site:SITE,company:A,calendar:calA,service:svcA,secret:key,identity,day,mode,...overrides};
    const result=await new Promise((resolve,reject)=>{
     const child=execFile('php',[fixture],{timeout:18000,maxBuffer:65536},(error,stdout)=>{
      if(error){reject(Error('PHP wire child failed'));return;}
      try{resolve(JSON.parse(stdout));}catch{reject(Error('Invalid PHP wire result'));}
     });
     child.stdin.end(JSON.stringify(input));
    });
    assert.equal(result.identity,identity);
    return result;
   };
   const before=await counts(),eventBefore=events.length;
   const lost=await php('lost');
   assert.equal(lost.transportStatus,200,'real canonical writer committed before the response was discarded');
   assert.deepEqual(lost.result,{status:'unconfirmed'});
   const committed=await counts();
   assert.equal(committed.bookings,before.bookings+1);
   assert.equal(committed.receipts,before.receipts+1);
   assert.equal(events.length,eventBefore+1);
   const retry=await php('ok');
   assert.equal(retry.transportStatus,200);
   assert.equal(retry.result.status,'confirmed');
   assert.equal(retry.key,lost.key);
   assert.notEqual(retry.nonce,lost.nonce);
   assert.equal(retry.result.id,lost.committedId);
   const actual=(await pool.query('SELECT company_id,price_cents,currency FROM chatbot_appointments WHERE id=$1',[retry.result.id])).rows[0];
   assert.deepEqual(actual,{company_id:A,price_cents:12000,currency:'AUD'});
   const tampered=await php('tamper');
   assert.equal(tampered.transportStatus,200);
   assert.deepEqual(tampered.result,{status:'unconfirmed'});
   assert.equal(tampered.key,lost.key);
   const foreign=await php('ok',rotated,{calendar:calB});
   assert.equal(foreign.transportStatus,404);
   assert.deepEqual(foreign.result,{status:'unconfirmed'});
   await pool.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1",[E]);
   const revoked=await php('ok');
   assert.equal(revoked.transportStatus,401);
   assert.deepEqual(revoked.result,{status:'unconfirmed'});
   const nextConnection=randomUUID(),nextSecret=randomBytes(32).toString('hex');
   await insert(nextConnection,A,SITE,nextSecret);
   const ungranted=await php('ok',nextSecret);
   assert.equal(ungranted.transportStatus,401);
   env.TZFD_BOOKING_CONNECTION_IDS=nextConnection;
   await grant(nextConnection);
   const rotatedReply=await php('ok',nextSecret);
   assert.equal(rotatedReply.transportStatus,200);
   assert.equal(rotatedReply.key,lost.key);
   assert.deepEqual(rotatedReply.result,retry.result);
   const stale=await php('ok',rotated);
   assert.equal(stale.transportStatus,401);
   assert.deepEqual(stale.result,{status:'unconfirmed'});
   const disconnected=await php('ok',nextSecret,{paired:false});
   assert.equal(disconnected.transportStatus,null);
   assert.deepEqual(disconnected.result,{status:'unconfirmed'});
   assert.equal((await counts()).bookings,committed.bookings);
   assert.equal((await counts()).receipts,committed.receipts);
   assert.equal(events.length,eventBefore+1);
   t.diagnostic('FRONT_DESK_PHP_WIRE_OK: actual pinned PHP connector, real HTTP/PG, lost response, retry, tamper, foreign calendar, revoke, rotation, stale key, disconnected');
  }
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  await pool.end();await scratch.drop();
 }
});
