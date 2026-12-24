import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createBookingReminderSettings,isBookingReminderActive} from '../../server/workforce/smart-tasks/booking-reminder-settings.ts';
import {registerBookingReminderSettingsRoutes} from '../../server/routes/core/booking-reminder-settings-routes.ts';
import {gateRemindersByActivation} from '../../server/modules/chatbot/workers/boot.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',U='33333333-3333-4333-8333-333333333333';
test('booking reminders: owner switch gates the reminder dispatcher per company',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 let server;
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
   CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0058_smart_task_definitions']) await db.query(readMigration(m));
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES($1),('a-member'),('b-owner')",[U]);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$2,'owner'),('a-member',$2,'member'),('b-owner',$3,'owner')",[U,A,B]);
  let available=false;
  const deps={pool,delivery:{channel:'email',leadMinutes:1440},available:()=>available};
  const sent=[];
  const reminders=gateRemindersByActivation({async runDue(co){sent.push(co);return {due:1,sent:1,failed:0,skipped:0};}},co=>isBookingReminderActive(pool,co));
  const owner=createBookingReminderSettings({companyId:A,actorUserId:U},deps);

  // Off until the owner switches it on: the dispatcher is never reached.
  const initial=await owner.get();
  assert.deepEqual({state:initial.state,revision:initial.revision,available:initial.available,channel:initial.channel,leadMinutes:initial.leadMinutes},
   {state:'not_configured',revision:null,available:false,channel:'email',leadMinutes:1440});
  assert.deepEqual(await reminders.runDue(A),{due:0,sent:0,failed:0,skipped:0});
  await assert.rejects(createBookingReminderSettings({companyId:A,actorUserId:'a-member'},deps).get(),/forbidden/);
  await assert.rejects(createBookingReminderSettings({companyId:A,actorUserId:'a-member'},deps).change({action:'activate',expectedRevision:null,confirmed:true}),/forbidden/);
  await assert.rejects(createBookingReminderSettings({companyId:A,actorUserId:'b-owner'},deps).get(),/forbidden/);

  const on=await owner.change({action:'activate',expectedRevision:null,confirmed:true});
  assert.deepEqual([on.state,on.revision,on.version],['active',2,'1.0.0']);
  await assert.rejects(owner.change({action:'activate',expectedRevision:null,confirmed:true}),/conflict/);
  assert.deepEqual(await reminders.runDue(A),{due:1,sent:1,failed:0,skipped:0});
  assert.deepEqual(await reminders.runDue(B),{due:0,sent:0,failed:0,skipped:0});
  assert.equal((await createBookingReminderSettings({companyId:B,actorUserId:'b-owner'},deps).get()).state,'not_configured');
  assert.deepEqual(sent,[A]);

  // A stored definition that is not the shipped template never sends, and settings refuse to touch it.
  await db.query("UPDATE smart_task_definitions SET definition=jsonb_set(definition,'{objective}',to_jsonb($2::text)) WHERE company_id=$1 AND task_id='booking-confirmation-reminder'",[A,'Remind customers about every booking, including unconfirmed ones.']);
  assert.equal(await isBookingReminderActive(pool,A),false);
  await assert.rejects(owner.get(),/conflict/);
  await db.query("UPDATE smart_task_definitions SET definition=jsonb_set(definition,'{objective}',to_jsonb($2::text)) WHERE company_id=$1 AND task_id='booking-confirmation-reminder'",[A,'When a booking is confirmed, ask for approval to schedule a reminder through the consent gate.']);
  assert.equal(await isBookingReminderActive(pool,A),true);

  // An owner who no longer manages the company cannot keep reminders running.
  await db.query("UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",[U,A]);
  assert.equal(await isBookingReminderActive(pool,A),false);
  await db.query("UPDATE user_company_memberships SET role='owner' WHERE user_id=$1 AND company_id=$2",[U,A]);

  // Mounted routes: owner reads and pauses; others are refused.
  const app=express();app.use(express.json());
  const sessions=new Map([['owner',{id:U,companyId:A}],['member',{id:'a-member',companyId:A}],['foreign',{id:'b-owner',companyId:A}]]);
  registerBookingReminderSettingsRoutes(app,{...deps,authenticate(req,res,next){const user=sessions.get(req.get('authorization'));if(!user){res.status(401).json({error:'Authentication required'});return;}req.user=user;req.userId=user.id;next();}});
  server=await new Promise(resolve=>{const http=app.listen(0,'127.0.0.1',()=>resolve(http));});
  const url='http://127.0.0.1:'+server.address().port+'/api/desk/business/smart-tasks/booking-reminder';
  const request=async(token,method='GET',body)=>{const r=await fetch(url,{method,headers:{authorization:token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,...await r.json()};};
  available=true;
  const read=await request('owner');assert.equal(read.status,200);assert.equal(read.data.state,'active');assert.equal(read.data.available,true);
  assert.equal((await request('member')).status,403);
  assert.equal((await request('foreign')).status,403);
  assert.equal((await request('nobody')).status,401);
  assert.equal((await request('owner','PUT',{action:'pause',expectedRevision:1,confirmed:true})).status,409);
  assert.equal((await request('owner','PUT',{action:'pause',expectedRevision:2})).status,400);
  const paused=await request('owner','PUT',{action:'pause',expectedRevision:2,confirmed:true});
  assert.equal(paused.status,200);assert.deepEqual([paused.data.state,paused.data.revision],['paused',3]);
  assert.deepEqual(await reminders.runDue(A),{due:0,sent:0,failed:0,skipped:0});
  const resumed=await request('owner','PUT',{action:'activate',expectedRevision:3,confirmed:true});
  assert.equal(resumed.data.state,'active');
  assert.equal((await reminders.runDue(A)).sent,1);
  assert.deepEqual(sent,[A,A]);
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  await pool.end();await db.end();await scratch.drop();
 }
});
