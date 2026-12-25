// Opt-in diagnostic, not a normal workflow or release gate.
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import http from 'node:http';
import {dirname,join} from 'node:path';
import pg from 'pg';
import express from 'express';
import {drizzle} from 'drizzle-orm/node-postgres';
import {sql} from 'drizzle-orm';
import {prepareTenantPostgres} from '../../../scripts/tenant-postgres-prepare.mjs';
import {createScratchDatabase, enabled, readMigration} from '../support/tenancy-migration-chain.mjs';
import {registerSignedFrontDeskBookingRoute} from '../../../server/infrastructure/front-desk/booking-transaction.ts';
import {createBookingService} from '../../../server/modules/chatbot/bookings/booking-service.ts';
import {createDrizzleBookingStorage} from '../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
import {withTenant} from '../../../server/infrastructure/database/tenant-context.ts';
import {createBookingSiteGrantStore} from '../../../server/infrastructure/front-desk/booking-grant-store.ts';
import {insertUsers} from '../tenant-postgres-support.mjs';
import {bookingPath,createBookingReplyRelay} from '../support/front-desk-booking-reply-relay.mjs';
import {createPostgresFrontDeskStore} from '../../../server/infrastructure/front-desk/store-pg.ts';
import {createFrontDeskService} from '../../../server/infrastructure/front-desk/service.ts';
import {createFrontDeskPluginHandlers} from '../../../server/routes/core/front-desk-plugin-handlers.ts';
import {encryptCredentialValue,decryptCredentialValue} from '../../../server/utils/credential-crypto.ts';
import {createPluginCommercialEntitlement} from '../../../server/infrastructure/front-desk/plugin-commercial-entitlement.ts';
import {registerBookingCatalogueRoute} from '../../../server/infrastructure/front-desk/booking-catalogue.ts';

assert.equal(enabled,true,'Disposable native PostgreSQL is required');
// Native diagnostic transport is loopback only; no model/provider object is constructed.
const fetchLocal=globalThis.fetch.bind(globalThis);
let localPhase=false;
globalThis.fetch=(target,options)=>{
  const url=new URL(typeof target==='string'||target instanceof URL?target:target.url);
  assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');
  assert.ok(url.port&&!url.username&&!url.password&&!url.hash);
  if (url.search) {
    if (url.port==='8090'&&url.pathname==='/'&&/^\?page_id=[1-9][0-9]*$/.test(url.search)) { /* exact fixture page */ }
    else {
      assert.ok(localPhase&&url.port==='8090'&&url.pathname==='/wp-admin/admin-post.php');
      const keys=['action','booking_id','form_id','version','issued','expires','token','date','start'];
      if(url.searchParams.has('completed')){keys.push('completed');assert.equal(url.searchParams.get('completed'),'1');}
      assert.equal([...url.searchParams.keys()].length,keys.length);
      for(const key of keys)assert.equal(url.searchParams.getAll(key).length,1);
      assert.equal(url.searchParams.get('action'),'tzsem_customer_reschedule');
      for(const key of ['booking_id','form_id','issued','expires'])assert.ok(/^[1-9][0-9]*$/.test(url.searchParams.get(key)||''),'Invalid local signed numeric field');
      for(const key of ['version','token'])assert.ok(/^[a-f0-9]{64}$/.test(url.searchParams.get(key)||''),'Invalid local signed token field');
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date')||''));assert.equal(url.searchParams.get('start'),'11:00');
    }
  }
  const manual=localPhase&&url.port==='8090'&&['/','/wp-admin/admin-post.php'].includes(url.pathname)&&options?.redirect==='manual';
  return fetchLocal(target,{...options,redirect:manual?'manual':'error'});
};
assert.match(process.env.WP_DIR??'',/^\/tmp\/477-wp-pilot\.[A-Za-z0-9]+\/wp$/);
const stage=dirname(process.env.WP_DIR);
assert.equal(process.env.WP_CLI,join(stage,'wp-cli.phar'));
const fixture=join(stage,'diagnostic-477','installed-booking-transport.php');
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return 'http://127.0.0.1:'+s.address().port+bookingPath;};
const close=s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();});
const scope='frontdesk-installed-pilot';
const tenant=randomUUID(),other=randomUUID();
const cryptoEnv={CREDENTIAL_ENCRYPTION_KEY:randomBytes(32).toString('base64')};
const crypto={encrypt:value=>encryptCredentialValue(value,cryptoEnv),decrypt:value=>decryptCredentialValue(value,cryptoEnv)};
const scratch=await createScratchDatabase();
const pool=new pg.Pool({connectionString:scratch.url,max:5});
let writer, proxy, publicServer;
try {
  await prepareTenantPostgres(scratch.url);
  await pool.query(readMigration('0030_tzfd_site_connections'));
  await pool.query(readMigration('0073_tzfd_paid_site_grants'));
  await pool.query(readMigration('0041_company_invitations'));
  await pool.query("CREATE TABLE IF NOT EXISTS audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await pool.query(readMigration('0050_business_api_authority'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants'));
  await pool.query("INSERT INTO companies(id,name) VALUES($1,'Synthetic A'),($2,'Synthetic B')",[tenant,other]);
  await insertUsers(pool,[{id:'pilot-owner'},{id:'pilot-other-owner'}]);
  await pool.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('pilot-owner',$1,'owner'),('pilot-other-owner',$2,'owner')",[tenant,other]);
  // Empty commercial storage: actual native resolver must return signed Free, not an invented paid plan.
  await pool.query("CREATE TABLE IF NOT EXISTS public.plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric,yearly_price numeric,is_active boolean,features jsonb); CREATE TABLE IF NOT EXISTS public.user_subscriptions(id varchar PRIMARY KEY,user_id varchar,company_id uuid,plan_id varchar,status text,current_period_start timestamp,current_period_end timestamp);");
  await pool.query(readMigration('0077_company_ai_monthly_budget'));
  const pairingService=createFrontDeskService({
    store:createPostgresFrontDeskStore({pool,inTenant:(co,fn)=>withTenant(pool,co,fn)}),
    crypto,featureEndpoint:'https://titanzero.pro/api/tzfd/v1/ai',model:null,meter:null,
    paidAccess:createPluginCommercialEntitlement(pool),
  });
  const created=await pairingService.createConnection(tenant,'pilot-owner','Disposable paired site');
  const otherCreated=await pairingService.createConnection(other,'pilot-other-owner','Disposable other site');
  assert.equal(created.limitReached,false); assert.equal(otherCreated.limitReached,false);
  const connection=created.id,secret=created.siteSecret;
  const grantStore=createBookingSiteGrantStore((co,work)=>withTenant(pool,co,work));
  const db=drizzle(pool);
  const bookingService=createBookingService({storage:createDrizzleBookingStorage({db}),enabled:true,now:()=>new Date()});
  const hours=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d=>[d,{enabled:true,start:'00:00',end:'23:59'}]));
  const calendar=(await bookingService.createCalendar(tenant,{name:'Synthetic booking intake',timezone:'UTC',availability:hours,buffer_minutes:0})).id;
  const service=(await pool.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Synthetic clean','fixed',12000,'AUD',60) RETURNING id",[tenant])).rows[0].id;
  const day=new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
  const app=express();
  app.use(express.json({verify:(req,res,buf)=>{req.rawBody=buf;}}));
  const events=[];
  const routeEnv={CHATBOT_BOOKINGS_ENABLED:'true',TZFD_BOOKING_ENABLED:'true',TZFD_BOOKING_CONNECTION_IDS:connection};
  const noLimit=(req,res,next)=>next();
  registerSignedFrontDeskBookingRoute(app,{db,decrypt:crypto.decrypt,env:routeEnv,clock:Date.now,bridgeEvent:()=>events.push(true),rateLimiter:noLimit});
  registerBookingCatalogueRoute(app,{db,decrypt:crypto.decrypt,env:routeEnv,clock:Date.now,rateLimiter:noLimit});
  const handlers=createFrontDeskPluginHandlers(pairingService,()=>{throw new Error('Native handler unexpected failure');});
  app.post('/api/tzfd/pair',handlers.pair);
  app.get('/api/tzfd/entitlements',handlers.entitlements);
  writer=http.createServer(app);
  const writerUrl=await listen(writer), writerOrigin=new URL(writerUrl).origin;
  const relay=createBookingReplyRelay(writerUrl,{dropFirstConfirmedReply:true});
  const calls=[], bookingCalls=[];
  const paths=new Map([['/api/tzfd/pair','POST'],['/api/tzfd/entitlements','GET'],['/api/tzfd/v1/booking-catalogue','POST'],['/api/tzfd/v1/booking-availability','POST'],[bookingPath,'POST']]);
  let lastBooking;
  let proxyFailed=false;
  proxy=http.createServer(async(req,res)=>{
    try {
      assert.equal(paths.get(req.url),req.method);
      const chunks=[];let size=0;
      for await(const chunk of req) { size+=chunk.length; assert.ok(size<=8192); chunks.push(chunk); }
      const body=Buffer.concat(chunks);
      const forwarded={};
      for(const [name,value] of Object.entries(req.headers)) {
        if(name==='content-type'||name==='authorization'||name.startsWith('x-tzfd-')) forwarded[name]=value;
      }
      let reply;
      if(req.url===bookingPath){
        const decoded=JSON.parse(body);assert.equal(decoded.site,scope);
        reply=await relay(body,forwarded);
        bookingCalls.push({key:decoded.idempotency_key,nonce:req.headers['x-tzfd-nonce'],status:reply.status,upstream:reply.upstreamStatus});
        lastBooking={body,headers:forwarded};
      } else {
        // No redirects or arbitrary destinations; exact native response bytes and signed headers.
        const upstream=await fetch(writerOrigin+req.url,{method:req.method,headers:forwarded,body:req.method==='POST'?body:undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
        const bytes=Buffer.from(await upstream.arrayBuffer());assert.ok(bytes.length<=65536);
        const headers={};for(const [k,v] of upstream.headers){if(k==='content-type'||k.startsWith('x-tzfd-'))headers[k]=v;}
        reply={status:upstream.status,headers,body:bytes,upstreamStatus:upstream.status};
      }
      calls.push({path:req.url,status:reply.status,upstream:reply.upstreamStatus});
      res.writeHead(reply.status,reply.headers);res.end(reply.body);
    } catch {proxyFailed=true;res.writeHead(502).end();}
  });
  const loop=await listen(proxy);
  const wp=(phase,extra={})=>new Promise((resolve,reject)=>{
    const child=execFile('sudo',['-u','nobody','env','TZFD_PILOT_NATIVE=joint','TZFD_PILOT_LOOPBACK='+loop,'php',
      process.env.WP_CLI,'--path='+process.env.WP_DIR,'--user=1','eval-file',fixture],
    {timeout:30000,maxBuffer:16384},(error,stdout)=>{
      if(error){reject(new Error('Installed WordPress failed in '+phase+' phase'));return;}
      try{resolve(JSON.parse(stdout));}catch{reject(new Error('Invalid WordPress result in '+phase+' phase'));}
    });
    child.stdin.end(JSON.stringify({phase,site:scope,company:tenant,calendar,service,secret,day,...extra}));
  });
  const counts=async()=>({
    bookings:(await pool.query('SELECT count(*)::int AS n FROM chatbot_appointments')).rows[0].n,
    receipts:(await pool.query('SELECT count(*)::int AS n FROM chatbot_booking_requests')).rows[0].n,
  });
  assert.deepEqual(await counts(),{bookings:0,receipts:0});
  assert.deepEqual(await wp('pair',{code:created.pairingCode}),{status:'pairing_checked'});
  assert.deepEqual(calls.map(x=>[x.path,x.status]),[['/api/tzfd/pair',200],['/api/tzfd/entitlements',200]]);
  const paired=(await pool.query('SELECT status,site_id,secret_ciphertext FROM tzfd_site_connections WHERE id=$1 AND company_id=$2',[connection,tenant])).rows[0];
  assert.equal(paired.status,'active');assert.equal(paired.site_id,scope);assert.notEqual(paired.secret_ciphertext,secret);
  const grant=await grantStore.get(tenant,connection,'pilot-owner');assert.equal(grant.allowed,false);
  assert.equal((await grantStore.set(tenant,connection,'pilot-owner',{allowed:true,revision:grant.revision})).allowed,true);
  assert.deepEqual(await wp('pair_replay',{code:created.pairingCode}),{status:'pairing_checked'});
  assert.equal(calls.at(-1).status,404);
  assert.deepEqual(await wp('pair_wrong_company',{code:otherCreated.pairingCode,secret:otherCreated.siteSecret}),{status:'pairing_checked'});
  assert.equal(calls.at(-1).status,409);
  const mapped=await wp('map');
  assert.equal(mapped.status,'mapped');assert.ok(Number.isSafeInteger(mapped.page)&&mapped.page>0);
  assert.deepEqual([calls.at(-1).path,calls.at(-1).status],['/api/tzfd/v1/booking-catalogue',200]);
  const beforeNegative=calls.length;
  assert.deepEqual(await wp('wrong_company',{company_wrong:other}),{status:'unconfirmed'});
  assert.deepEqual(await wp('wrong_site'),{status:'unconfirmed'});
  assert.deepEqual(await wp('expired'),{status:'unconfirmed'});
  assert.equal(calls.length,beforeNegative,'Local scope/expiry failures must not dispatch');
  assert.deepEqual(await counts(),{bookings:0,receipts:0});
  // Exercise actual installed public form handler, then original-record recovery AJAX.
  // UID firewall established by workflow before this synthetic server starts.
  const base='http://127.0.0.1:8090';
  const page=base+'/?page_id='+mapped.page;
  publicServer=spawn('sudo',['-u','nobody','env','TZFD_PILOT_PUBLIC=1','TZFD_PILOT_LOOPBACK='+loop,'php','-S','127.0.0.1:8090','-t',process.env.WP_DIR],
    {stdio:'ignore',detached:true});
  const cookies=new Map();
  async function publicRequest(url,options={}){
    const parsed=new URL(url);
    assert.equal(parsed.origin,base);assert.ok(parsed.pathname==='/'||parsed.pathname==='/wp-admin/admin-ajax.php'||(localPhase&&parsed.pathname==='/wp-admin/admin-post.php'));
    const headers=new Headers(options.headers);
    if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
    const response=await fetch(url,{...options,headers,redirect:options.redirect==='manual'&&localPhase?'manual':'error',signal:AbortSignal.timeout(25000)});
    for(const raw of response.headers.getSetCookie()){
      const first=raw.split(';',1)[0],eq=first.indexOf('=');
      if(eq>0)cookies.set(first.slice(0,eq),first.slice(eq+1));
    }
    return {status:response.status,body:await response.text(),location:response.headers.get('location')};
  }
  let formPage;
  for(let i=0;i<40;i++){
    try{const r=await publicRequest(page);if(r.status===200){formPage=r.body;break;}}catch{}
    await delay(250);
  }
  assert.ok(formPage,'Disposable public WP page did not start');
  function inputValue(html,name){
    const tag=(html.match(/<input\b[^>]*>/gi)||[]).find(t=>t.match(/(?:^|\s)name="([^"]*)"/)?.[1]===name);
    return tag?.match(/\bvalue="([^"]*)"/)?.[1]||'';
  }
  const nonce=inputValue(formPage,'anonce'),seq=inputValue(formPage,'tz_sem_pform_psequence');
  assert.ok(nonce&&seq,'Public form nonce or sequence missing');
  const recoveryToken=randomBytes(32).toString('hex');
  const payload=new URLSearchParams({
    tz_sem_scheduling_pform_process:'1',tz_sem_scheduling_id:'1',tz_sem_pform_psequence:seq,anonce:nonce,
    ['fieldname1'+seq]:day+' 10:00/11:00 0 1',['name'+seq]:'Synthetic customer',['email'+seq]:'wire@example.test',
    tzsem_recovery_token:recoveryToken,
  });
  const lostPublic=await publicRequest(page,{method:'POST',body:payload});
  assert.ok(lostPublic.status>=200&&lostPublic.status<300,'Public booking handler did not return a page');
  assert.match(lostPublic.body,/The connected booking could not be confirmed/);
  assert.doesNotMatch(lostPublic.body,/Your booking is confirmed/);
  assert.deepEqual([bookingCalls[0]?.upstream,bookingCalls[0]?.status],[200,503]);
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.deepEqual(await wp('local_count'),{bookings:0,mail_attempts:0});
  const canonical=(await pool.query('SELECT id,company_id,price_cents,currency FROM chatbot_appointments')).rows;
  assert.equal(canonical[0]?.company_id,tenant);
  assert.equal(canonical[0]?.price_cents,12000);
  assert.equal(canonical[0]?.currency,'AUD');
  // Disposable catalogue drift after the original native booking committed but its reply was lost.
  // The WordPress form still pins its original 60-minute service. Signed reads must not expose new-length slots.
  const changedDuration=await pool.query('UPDATE business_services SET duration_minutes=90,version=version+1 WHERE company_id=$1 AND id=$2 AND duration_minutes=60',[tenant,service]);
  assert.equal(changedDuration.rowCount,1);
  const driftSlots=await publicRequest(page,{method:'POST',body:new URLSearchParams({tz_sem_app_action:'get_native_slots',formid:'1',formfield:'fieldname1',date:day,service:'pilot-service'})});
  assert.equal(driftSlots.status,503);assert.deepEqual(JSON.parse(driftSlots.body),{connected:true,available:false});
  assert.deepEqual([calls.at(-1).path,calls.at(-1).status],['/api/tzfd/v1/booking-availability',200]);
  assert.equal(bookingCalls.length,1);assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.deepEqual(await wp('local_count'),{bookings:0,mail_attempts:0});
  async function recoverPublic(){
    const rendered=await publicRequest(page);
    assert.equal(rendered.status,200);
    const markup=rendered.body.match(/<div[^>]*data-tzsem-recovery[^>]*>/)?.[0]||'';
    const recoveryNonce=markup.match(/data-nonce="([^"]+)"/)?.[1]||'';
    const recoveryUrl=markup.match(/data-url="([^"]+)"/)?.[1]||'';
    assert.ok(recoveryNonce&&recoveryUrl,'Public recovery controls unavailable');
    const recovered=await publicRequest(recoveryUrl,{method:'POST',body:new URLSearchParams({
      action:'tzsem_booking_recover',nonce:recoveryNonce,form:'1',token:recoveryToken,
    })});
    return {status:recovered.status,data:JSON.parse(recovered.body)};
  }
  const retry=await recoverPublic();
  assert.equal(retry.status,200);assert.equal(retry.data.status,'confirmed');
  assert.equal(retry.data.id,canonical[0]?.id);
  assert.deepEqual([bookingCalls[1]?.upstream,bookingCalls[1]?.status],[200,200]);
  assert.equal(bookingCalls[1]?.key,bookingCalls[0]?.key);
  assert.notEqual(bookingCalls[1]?.nonce,bookingCalls[0]?.nonce);
  console.log('INSTALLED_WP_DURATION_DRIFT_OK: changed native duration refused by mapped public read; exact earlier receipt still recovered.');
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.deepEqual(await wp('local_count'),{bookings:0,mail_attempts:0});
  const replay=await fetch(writerUrl,{method:'POST',headers:lastBooking.headers,body:lastBooking.body,redirect:'error'});
  assert.equal(replay.status,409,'Identical wire nonce cannot be replayed');await replay.arrayBuffer();
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  // The original key now refers to a moved confirmed record, not the original submitted slot.
  // Scope the actual canonical native move in this disposable database; no second create or remote call.
  const moved=await db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL ROLE desk_app`);
    await tx.execute(sql`SELECT set_config('app.company_id', ${tenant}, true)`);
    const native=createBookingService({storage:createDrizzleBookingStorage({db:tx}),enabled:true,now:()=>new Date(),bridgeEvent:()=>{},events:{emit:async()=>{}}});
    return native.reschedule(tenant,canonical[0].id,{starts_at:day+'T12:00:00Z',ends_at:day+'T13:00:00Z'},{expectedVersion:1});
  });
  assert.equal(moved.version,2);assert.equal(moved.status,'confirmed');
  assert.equal(moved.startsAt.toISOString(),day+'T12:00:00.000Z');
  const movedRetry=await recoverPublic();
  assert.equal(movedRetry.status,200);assert.deepEqual(movedRetry.data,{status:'existing',id:canonical[0].id});
  assert.deepEqual([bookingCalls[2]?.upstream,bookingCalls[2]?.status],[200,200]);
  assert.equal(bookingCalls[2]?.key,bookingCalls[0]?.key);
  assert.notEqual(bookingCalls[2]?.nonce,bookingCalls[1]?.nonce);
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.deepEqual(await wp('local_count'),{bookings:0,mail_attempts:0});
  console.log('INSTALLED_WP_MOVED_RECEIPT_RECONCILIATION_OK: exact original key recovered moved confirmed booking as existing, not original-slot confirmation.');
  assert.equal(await pairingService.revokeConnection(tenant,connection),true);
  const revoked=await recoverPublic();
  assert.equal(revoked.status,503);assert.deepEqual(revoked.data,{status:'unconfirmed'});
  assert.deepEqual(await wp('local_count'),{bookings:0,mail_attempts:0});
  assert.deepEqual([bookingCalls[3]?.upstream,bookingCalls[3]?.status],[401,401]);
  assert.equal(bookingCalls[3]?.key,bookingCalls[0]?.key);
  assert.equal(new Set(bookingCalls.map(x=>x.nonce)).size,4);
  assert.equal(bookingCalls.length,4);
  assert.deepEqual(await wp('disconnect'),{status:'disconnected'});
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.equal(events.length,1);
  assert.equal(proxyFailed,false);
  console.log('INSTALLED_WP_NATIVE_PG_PUBLIC_OK: actual owner pairing and signed Free, reviewed mapping, public POST then recovery AJAX, one scoped booking and receipt, exact retry, replay/revocation denied, zero local rows or mail attempts.');
  const connectedCallCount=calls.length;
  localPhase=true;
  const local=await wp('local_before');
  assert.equal(local.form,mapped.local_form);assert.equal(local.page,mapped.local_page);assert.equal(local.field,mapped.local_field);
  assert.ok(Number.isSafeInteger(local.form)&&local.form>1);assert.ok(/^fieldname[0-9]+$/.test(local.field));assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(local.date));
  cookies.clear();
  const localPage=base+'/?page_id='+local.page;
  const renderedLocal=await publicRequest(localPage);assert.equal(renderedLocal.status,200);
  const localNonce=inputValue(renderedLocal.body,'anonce'),localSeq=inputValue(renderedLocal.body,'tz_sem_pform_psequence');
  assert.ok(localNonce&&localSeq,'Local public form nonce or sequence missing');
  const submittedLocal=await publicRequest(localPage,{method:'POST',redirect:'manual',body:new URLSearchParams({
    tz_sem_scheduling_pform_process:'1',tz_sem_scheduling_id:String(local.form),tz_sem_pform_psequence:localSeq,anonce:localNonce,
    [local.field+localSeq]:local.date+' 09:00/10:00 0 1',['name'+localSeq]:'Synthetic local customer',['email'+localSeq]:'local-477@example.test',
  })});
  if(submittedLocal.status===200){assert.ok(/Your booking is confirmed/.test(submittedLocal.body),'Local confirmation missing');}else{
    assert.ok([302,303].includes(submittedLocal.status)&&submittedLocal.location);
    const loc=new URL(submittedLocal.location,base);assert.equal(loc.origin,base);assert.equal(loc.pathname,'/');assert.ok(!loc.search||/^\?page_id=[1-9][0-9]*$/.test(loc.search));
  }
  const createdLocal=await wp('local_state');assert.equal(createdLocal.form,local.form);assert.ok(Number.isSafeInteger(createdLocal.id)&&createdLocal.id>0);
  assert.equal(createdLocal.date,local.date);assert.equal(createdLocal.slot,'09:00/10:00');assert.equal(createdLocal.status,'confirmed');assert.equal(createdLocal.confirmed_receipts,1);assert.equal(createdLocal.reschedule_receipt,null);assert.deepEqual(createdLocal.reschedule_events,[]);assert.deepEqual([createdLocal.wp_http,createdLocal.titan_transport],[0,0]);
  const link=await wp('local_link',{booking_id:createdLocal.id});assert.equal(link.id,createdLocal.id);assert.equal(link.form,local.form);assert.ok(/^[a-f0-9]{64}$/.test(link.version)&&/^[a-f0-9]{64}$/.test(link.token),'Local signed change link invalid');
  const qs=new URLSearchParams({action:'tzsem_customer_reschedule',booking_id:String(link.id),form_id:String(link.form),version:link.version,issued:String(link.issued),expires:String(link.expires),token:link.token,date:local.date,start:'11:00'});
  const rescheduleUrl=base+'/wp-admin/admin-post.php';
  const preview=await publicRequest(rescheduleUrl+'?'+qs);assert.equal(preview.status,200);assert.ok(/Review the new appointment time/.test(preview.body),'Local reschedule review missing');
  const localChangeNonce=inputValue(preview.body,'_wpnonce');assert.ok(localChangeNonce,'Local reschedule nonce missing');
  assert.deepEqual(await wp('local_state',{booking_id:createdLocal.id}),createdLocal,'Preview cannot change booking');
  const changeBody=new URLSearchParams(qs);changeBody.set('confirm_reschedule','1');changeBody.set('_wpnonce',localChangeNonce);
  const changed=await publicRequest(rescheduleUrl,{method:'POST',redirect:'manual',body:changeBody});assert.equal(changed.status,303);assert.ok(changed.location);
  const changedLocation=new URL(changed.location,base);assert.equal(changedLocation.origin,base);assert.equal(changedLocation.pathname,'/wp-admin/admin-post.php');assert.equal(changedLocation.searchParams.get('completed'),'1');
  assert.equal([...changedLocation.searchParams.keys()].length,[...qs.keys()].length+1);
  for(const [key,value] of qs)assert.ok(changedLocation.searchParams.getAll(key).length===1&&changedLocation.searchParams.get(key)===value,'Completion redirect changed signed identity');
  const completedLocal=await publicRequest(changedLocation.href);assert.equal(completedLocal.status,200);assert.ok(/Your appointment time has changed/.test(completedLocal.body),'Local completion view missing');
  const changedLocal=await wp('local_after',{booking_id:createdLocal.id});assert.equal(changedLocal.id,createdLocal.id);assert.equal(changedLocal.form,local.form);assert.equal(changedLocal.date,local.date);assert.equal(changedLocal.slot,'11:00/12:00');assert.equal(changedLocal.status,'confirmed');assert.equal(changedLocal.confirmed_receipts,1);assert.deepEqual(changedLocal.reschedule_receipt,{from_version:link.version,date:local.date,start:'11:00'});assert.deepEqual(changedLocal.reschedule_events,['rescheduled']);assert.deepEqual([changedLocal.wp_http,changedLocal.titan_transport],[0,0]);
  const replayChange=await publicRequest(rescheduleUrl,{method:'POST',redirect:'manual',body:changeBody});assert.equal(replayChange.status,303);assert.ok(replayChange.location);
  const replayLocation=new URL(replayChange.location,base);assert.equal(replayLocation.origin,base);assert.equal(replayLocation.pathname,changedLocation.pathname);assert.ok(replayLocation.searchParams.get('completed')==='1'&&[...replayLocation.searchParams.keys()].length===[...changedLocation.searchParams.keys()].length);
  for(const [key,value] of qs)assert.ok(replayLocation.searchParams.getAll(key).length===1&&replayLocation.searchParams.get(key)===value,'Replay redirect changed signed identity');
  assert.deepEqual(await wp('local_after',{booking_id:createdLocal.id}),changedLocal,'Local reschedule replay must not duplicate receipt');
  assert.equal(calls.length,connectedCallCount);assert.equal(bookingCalls.length,4);assert.deepEqual(await counts(),{bookings:1,receipts:1});assert.equal(events.length,1);
  assert.equal(proxyFailed,false);
  console.log('INSTALLED_WP_POST_DISCONNECT_LOCAL_OK: unmapped local form created and rescheduled once; mapped form retained; zero WordPress HTTP/Titan transport attempts; native receipt unchanged.');
} finally {
  if(publicServer?.pid){
    await new Promise(resolve=>execFile('sudo',['kill','-TERM','--','-'+publicServer.pid],()=>resolve()));
  }
  if(proxy)await close(proxy);
  if(writer)await close(writer);
  await pool.end();await scratch.drop();
}
