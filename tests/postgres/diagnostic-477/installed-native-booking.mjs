// Opt-in diagnostic, not a normal workflow or release gate.
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {dirname,join} from 'node:path';
import pg from 'pg';
import express from 'express';
import {drizzle} from 'drizzle-orm/node-postgres';
import {prepareTenantPostgres} from '../../../scripts/tenant-postgres-prepare.mjs';
import {createScratchDatabase, enabled, readMigration} from '../support/tenancy-migration-chain.mjs';
import {registerSignedFrontDeskBookingRoute} from '../../../server/infrastructure/front-desk/booking-transaction.ts';
import {createBookingService} from '../../../server/modules/chatbot/bookings/booking-service.ts';
import {createDrizzleBookingStorage} from '../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
import {withTenant} from '../../../server/infrastructure/database/tenant-context.ts';
import {createBookingSiteGrantStore} from '../../../server/infrastructure/front-desk/booking-grant-store.ts';
import {insertUsers} from '../tenant-postgres-support.mjs';
import {bookingPath,createBookingReplyRelay} from '../support/front-desk-booking-reply-relay.mjs';

assert.equal(enabled,true,'Disposable native PostgreSQL is required');
assert.match(process.env.WP_DIR??'',/^\/tmp\/477-wp-pilot\.[A-Za-z0-9]+\/wp$/);
const stage=dirname(process.env.WP_DIR);
assert.equal(process.env.WP_CLI,join(stage,'wp-cli.phar'));
const fixture=join(stage,'diagnostic-477','installed-booking-transport.php');
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return 'http://127.0.0.1:'+s.address().port+bookingPath;};
const close=s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();});
const scope='frontdesk-installed-pilot';
const tenant=randomUUID(),other=randomUUID(),connection=randomUUID();
const secret=randomBytes(32).toString('hex');
const scratch=await createScratchDatabase();
const pool=new pg.Pool({connectionString:scratch.url,max:5});
let writer, proxy;
try {
  await prepareTenantPostgres(scratch.url);
  await pool.query(readMigration('0030_tzfd_site_connections'));
  await pool.query(readMigration('0073_tzfd_paid_site_grants'));
  await pool.query(readMigration('0041_company_invitations'));
  await pool.query("CREATE TABLE IF NOT EXISTS audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await pool.query(readMigration('0050_business_api_authority'));
  await pool.query(readMigration('0089_tzfd_booking_site_grants'));
  await pool.query("INSERT INTO companies(id,name) VALUES($1,'Synthetic A'),($2,'Synthetic B')",[tenant,other]);
  await insertUsers(pool,[{id:'pilot-owner'}]);
  await pool.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('pilot-owner',$1,'owner')",[tenant]);
  await pool.query("INSERT INTO tzfd_site_connections(id,company_id,site_id,secret_ciphertext,status,paired_at) VALUES($1,$2,$3,$4,'active',clock_timestamp())",[connection,tenant,scope,secret]);
  const grantStore=createBookingSiteGrantStore((co,work)=>withTenant(pool,co,work));
  const grant=await grantStore.get(tenant,connection,'pilot-owner');
  assert.equal(grant.allowed,false);
  assert.equal((await grantStore.set(tenant,connection,'pilot-owner',{allowed:true,revision:grant.revision})).allowed,true);
  const db=drizzle(pool);
  const bookingService=createBookingService({storage:createDrizzleBookingStorage({db}),enabled:true,now:()=>new Date()});
  const hours=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d=>[d,{enabled:true,start:'00:00',end:'23:59'}]));
  const calendar=(await bookingService.createCalendar(tenant,{name:'Synthetic booking intake',timezone:'UTC',availability:hours,buffer_minutes:0})).id;
  const service=(await pool.query("INSERT INTO business_services(company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,'Synthetic clean','fixed',12000,'AUD',60) RETURNING id",[tenant])).rows[0].id;
  const day=new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
  const app=express();
  app.use(express.json({verify:(req,res,buf)=>{req.rawBody=buf;}}));
  const events=[];
  registerSignedFrontDeskBookingRoute(app,{db,decrypt:v=>v,env:{CHATBOT_BOOKINGS_ENABLED:'true',TZFD_BOOKING_ENABLED:'true',TZFD_BOOKING_CONNECTION_IDS:connection},clock:Date.now,bridgeEvent:()=>events.push(true),rateLimiter:(req,res,next)=>next()});
  writer=http.createServer(app);
  const relay=createBookingReplyRelay(await listen(writer),{dropFirstConfirmedReply:true});
  const calls=[];
  let proxyFailed=false;
  proxy=http.createServer(async(req,res)=>{
    try {
      assert.equal(req.url,bookingPath);
      assert.equal(req.method,'POST');
      const chunks=[];let size=0;
      for await(const chunk of req) {
        size+=chunk.length;
        assert.ok(size<=8192);
        chunks.push(chunk);
      }
      const body=Buffer.concat(chunks);
      const decoded=JSON.parse(body);
      assert.equal(decoded.site,scope);
      const reply=await relay(body,req.headers);
      calls.push({key:decoded.idempotency_key,nonce:req.headers['x-tzfd-nonce'],status:reply.status,upstream:reply.upstreamStatus});
      res.writeHead(reply.status,reply.headers);res.end(reply.body);
    } catch {proxyFailed=true;res.writeHead(502).end();}
  });
  const loop=await listen(proxy);
  const wp=phase=>new Promise((resolve,reject)=>{
    const child=execFile('sudo',['-u','nobody','env','TZFD_PILOT_NATIVE=joint','TZFD_PILOT_LOOPBACK='+loop,'php',
      process.env.WP_CLI,'--path='+process.env.WP_DIR,'--user=1','eval-file',fixture],
    {timeout:30000,maxBuffer:16384},(error,stdout)=>{
      if(error){reject(new Error('Installed WordPress failed in '+phase+' phase'));return;}
      try{resolve(JSON.parse(stdout));}catch{reject(new Error('Invalid WordPress result in '+phase+' phase'));}
    });
    child.stdin.end(JSON.stringify({phase,site:scope,company:tenant,calendar,service,secret,day}));
  });
  const counts=async()=>({
    bookings:(await pool.query('SELECT count(*)::int AS n FROM chatbot_appointments')).rows[0].n,
    receipts:(await pool.query('SELECT count(*)::int AS n FROM chatbot_booking_requests')).rows[0].n,
  });
  assert.deepEqual(await counts(),{bookings:0,receipts:0});
  assert.deepEqual(await wp('lost'),{status:'unconfirmed'});
  assert.deepEqual([calls[0]?.upstream,calls[0]?.status],[200,503]);
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  const canonical=(await pool.query('SELECT id,company_id,price_cents,currency FROM chatbot_appointments')).rows;
  assert.equal(canonical[0]?.company_id,tenant);
  assert.equal(canonical[0]?.price_cents,12000);
  assert.equal(canonical[0]?.currency,'AUD');
  const retry=await wp('retry');
  assert.equal(retry.status,'confirmed');
  assert.equal(retry.id,canonical[0]?.id);
  assert.deepEqual([calls[1]?.upstream,calls[1]?.status],[200,200]);
  assert.equal(calls[1]?.key,calls[0]?.key);
  assert.notEqual(calls[1]?.nonce,calls[0]?.nonce);
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  await pool.query("UPDATE tzfd_site_connections SET status='revoked' WHERE id=$1 AND company_id=$2",[connection,tenant]);
  assert.deepEqual(await wp('revoked'),{status:'unconfirmed'});
  assert.deepEqual([calls[2]?.upstream,calls[2]?.status],[401,401]);
  assert.equal(calls[2]?.key,calls[0]?.key);
  assert.equal(new Set(calls.map(x=>x.nonce)).size,3);
  assert.equal(calls.length,3);
  assert.deepEqual(await counts(),{bookings:1,receipts:1});
  assert.equal(events.length,1);
  assert.equal(proxyFailed,false);
  console.log('INSTALLED_WP_NATIVE_PG_OK: one scoped booking and receipt; exact retry recovered original; revocation refused; zero local WordPress rows.');
} finally {
  if(proxy)await close(proxy);
  if(writer)await close(writer);
  await pool.end();await scratch.drop();
}
