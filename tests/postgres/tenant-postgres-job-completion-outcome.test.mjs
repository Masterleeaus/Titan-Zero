import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import {registerOverdueSettingsRoutes} from '../../server/routes/core/overdue-settings-routes.ts';
import {createScheduler} from '../../server/workforce/runtime/scheduler.ts';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createJobVisit,assignJobVisit,changeJobVisit,changeWorkOrder} from '../../server/modules/business/job-visit-store.mjs';
import {getTenantJobCompletionReview,changeTenantJobCompletionReview,getTenantJobCompletionSettings,changeTenantJobCompletionSettings,configureTenantJobCompletionMode,dispatchTenantJobCompletionReview} from '../../server/workforce/smart-tasks/job-completion-runner.ts';
import {scheduleCompletionSweep} from '../../server/workforce/smart-tasks/completion-sweep.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',U='33333333-3333-4333-8333-333333333333';
test('native manual completion review: actual durable runner, semantic receipts, pause and tenant denial',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 let server;
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
   CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0058_smart_task_definitions','0059_smart_task_run_claims','0061_smart_task_effect_receipts','0070_smart_task_record_effects']) await db.query(readMigration(m));
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES($1),('a-member'),('b-owner')",[U]);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$2,'owner'),('a-member',$2,'member'),('b-owner',$3,'owner')",[U,A,B]);
  const c=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',1000,'AUD') RETURNING id",[A,c])).rows[0].id;
  const quote=(await db.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,1000,0,1000,'AUD') RETURNING id",[A,c])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[quote,job]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const s={companyId:A,actorUserId:U,jobId:job};
  const settings={companyId:A,actorUserId:U};
  const readSettings=()=>getTenantJobCompletionSettings(pool,settings);
  // Exercise the actual mounted configuration and activation handlers.
  let automaticAvailable=false;
  const app=express();app.use(express.json());
  const sessions=new Map([['owner',{id:U,companyId:A}],['member',{id:'a-member',companyId:A}],['foreign',{id:'b-owner',companyId:A}],['other',{id:'b-owner',companyId:B}]]);
  registerOverdueSettingsRoutes(app,{pool,enabled:()=>false,authorize:async()=>false,timezone:async()=>'UTC',completionAvailable:co=>co===A&&automaticAvailable,
   authenticate(req,res,next){const user=sessions.get(req.get('authorization'));if(!user){res.status(401).json({error:'Authentication required'});return;}req.user=user;req.userId=user.id;next();}
  });
  server=await new Promise(resolve=>{const http=app.listen(0,'127.0.0.1',()=>resolve(http));});
  const url='http://127.0.0.1:'+server.address().port+'/api/desk/business/smart-tasks/job-completion';
  async function request(token,method='GET',body,suffix=''){
   const response=await fetch(url+suffix,{method,headers:{authorization:token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:response.status,...await response.json()};
  }
  const initialHttp=await request('owner');assert.equal(initialHttp.status,200);assert.equal(initialHttp.data.manualOnly,true);assert.equal(initialHttp.data.automaticAvailable,false);
  assert.equal((await request('member')).status,403);
  assert.equal((await request('foreign')).status,403);
  assert.equal((await request('other')).data.automaticAvailable,false);
  assert.equal((await request('owner','PUT',{mode:'automatic',expectedRevision:null,confirmed:true},'/mode')).status,403);
  // Native boundary refuses malformed commands before acquiring a database connection.
  const noPool={connect(){throw Error('unexpected database access');}};
  const valid={action:'run',expectedRevision:null,planKey:'a'.repeat(64),confirmed:true};
  for(const bad of [
    {...valid,companyId:B}, {...valid,planKey:['a'.repeat(64)]},
    {...valid,action:'pause'}, Object.assign(Object.create({inherited:true}),valid),
    {...valid,expectedRevision:undefined}, {...valid,confirmed:false}
  ]) await assert.rejects(changeTenantJobCompletionReview(noPool,s,bad),/invalid/);
  await assert.rejects(changeTenantJobCompletionReview(noPool,{...s,jobId:[job]},valid),/invalid/);
  await assert.rejects(getTenantJobCompletionSettings(noPool,{...settings,companyId:[A]}),/invalid/);
  const dispatch=(allow=async()=>true)=>dispatchTenantJobCompletionReview(pool,s,allow);
  await assert.rejects(dispatch(async()=>false),/forbidden/);
  assert.equal(await dispatch(),null);
  const initial=await readSettings();
  assert.equal(initial.state,'not_configured');
  assert.equal(initial.manualOnly,true);
  await assert.rejects(getTenantJobCompletionSettings(pool,{...settings,actorUserId:'a-member'}),/forbidden/);
  await assert.rejects(changeTenantJobCompletionSettings(pool,settings,{action:'activate',expectedRevision:null,confirmed:true,companyId:B}),/invalid/);
  const configured=await changeTenantJobCompletionSettings(pool,settings,{action:'activate',expectedRevision:null,confirmed:true});
  assert.equal(configured.state,'active');assert.equal(configured.revision,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM smart_task_run_claims')).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,0);
  assert.equal((await getTenantJobCompletionSettings(pool,{companyId:B,actorUserId:'b-owner'})).state,'not_configured');
  await assert.rejects(changeTenantJobCompletionSettings(pool,settings,{action:'activate',expectedRevision:null,confirmed:true}),/conflict/);
  const read=()=>getTenantJobCompletionReview(pool,s);
  const change=(v,action='run')=>changeTenantJobCompletionReview(pool,s,{action,expectedRevision:v.revision,planKey:v.planKey,confirmed:true});
  await assert.rejects(getTenantJobCompletionReview(pool,{...s,actorUserId:'a-member'}),/forbidden/);
  await assert.rejects(getTenantJobCompletionReview(pool,{...s,companyId:B,actorUserId:'b-owner'}),/not_found/);
  const start=new Date('2027-01-01T00:00:00Z'),end=new Date('2027-01-01T01:00:00Z');
  const v=await scope(A,x=>createJobVisit(x,A,job,start,end));
  await scope(A,x=>assignJobVisit(x,A,job,v.id,U));
  await scope(A,x=>changeWorkOrder(x,A,job,'scheduled'));
  await scope(A,x=>changeJobVisit(x,A,job,v.id,'arrived'));
  await scope(A,x=>changeJobVisit(x,A,job,v.id,'in_progress'));
  await scope(A,x=>changeWorkOrder(x,A,job,'in_progress'));
  const stale=await read();
  // Seed historical time on the legal in-progress -> completed transition, not by editing a closed visit.
  await db.query("UPDATE visits SET status='completed',arrived_at=now()-interval '4 hours',completed_at=now()-interval '3 hours',tech_notes='Verified work' WHERE id=$1",[v.id]);
  await assert.rejects(change(stale),/conflict/);
  const review=await read();
  assert.equal(review.readiness.state,'ready');assert.equal(review.summary,null);
  assert.equal(review.invoice.status,'blocked');assert.equal(review.notices.length,1);
  assert.equal(await dispatch(),null); // visit completion alone cannot trigger job completion
  const first=await change(review);
  assert.equal(first.run.outcome,'completed');assert.equal(first.run.aiCalls,0);
  assert.equal(first.runPhase,'completed');assert.ok(first.notices[0].staffTaskId);
  assert.equal((await change(first)).run.outcome,'duplicate');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,1);
  // Complete the historical fixture through the guarded transition, leaving closed visits immutable.
  await db.query("UPDATE work_orders SET status='completed',completed_at=now()-interval '2 hours' WHERE id=$1",[job]);
  const completed=await read();
  assert.equal(completed.summaryState,'verified');assert.equal(completed.summary.status,'draft');
  assert.equal(completed.invoice.status,'approval_required');assert.ok(completed.missingInvoice);
  assert.deepEqual(completed.invoice.evidence,{quoteId:quote,jobId:job,clientId:c,currency:'AUD',subtotalCents:1000,taxCents:0,totalCents:1000});
  // Old manual activation never authorizes automatic dispatch or the real callback.
  let clock=Date.now(),allowlist=[A],reports=[];
  const scheduler=createScheduler({now:()=>clock,retry:{baseMs:1000,maxMs:1000,maxAttempts:1}});
  scheduleCompletionSweep({schedule:scheduler.schedule,pool,now:()=>clock,companies:()=>allowlist,report:counts=>reports.push(counts)});
  const tick=async()=>{await scheduler.tick();clock+=15*60_000;};
  await tick();
  assert.equal(await dispatch(),null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM staff_tasks")).rows[0].n,1);
  const manualPaused=await changeTenantJobCompletionSettings(pool,settings,{action:"pause",expectedRevision:completed.revision,confirmed:true});
  const modeRequest={mode:"automatic",expectedRevision:manualPaused.revision,confirmed:true};
  await assert.rejects(configureTenantJobCompletionMode(pool,settings,modeRequest),/forbidden/);
  await assert.rejects(configureTenantJobCompletionMode(pool,{...settings,actorUserId:"a-member"},modeRequest,()=>true),/forbidden/);
  automaticAvailable=true;
  assert.equal((await request('owner','GET')).data.automaticAvailable,true);
  assert.equal((await request('member','PUT',modeRequest,'/mode')).status,403);
  assert.equal((await request('foreign','PUT',modeRequest,'/mode')).status,403);
  assert.equal((await request('other','PUT',{...modeRequest,expectedRevision:null},'/mode')).status,403);
  assert.equal((await request('owner','PUT',{...modeRequest,confirmed:false},'/mode')).status,400);
  const saved=await request('owner','PUT',modeRequest,'/mode');assert.equal(saved.status,200);
  const automatic=saved.data;
  assert.equal((await request('owner','PUT',modeRequest,'/mode')).status,409);
  assert.equal(automatic.manualOnly,false);assert.equal(automatic.version,"1.0.1");assert.equal(automatic.state,"paused");
  assert.equal(await dispatch(),null);await assert.rejects(change(await read()),/conflict/);
  await assert.rejects(changeTenantJobCompletionSettings(pool,settings,{action:"activate",expectedRevision:automatic.revision,confirmed:true}),/forbidden/);
  automaticAvailable=false;
  const activateBody={action:"activate",expectedRevision:automatic.revision,confirmed:true};
  assert.equal((await request('owner','PUT',activateBody)).status,403);
  automaticAvailable=true;
  const enabledHttp=await request('owner','PUT',activateBody);assert.equal(enabledHttp.status,200);
  const activeAuto=enabledHttp.data;assert.equal(activeAuto.state,"active");
  assert.equal((await request('owner','PUT',{mode:'manual',expectedRevision:activeAuto.revision,confirmed:true},'/mode')).status,409);
  allowlist=[B];await tick();
  assert.equal((await db.query("SELECT count(*)::int AS n FROM staff_tasks")).rows[0].n,1);
  // Both explicitly listed companies are visited in one scheduled sweep, but only A has an active task.
  allowlist=[A,B];await tick();
  const second=await read();assert.equal(second.runPhase,"completed");assert.equal(second.manualOnly,false);
  assert.equal(reports.at(-1).dispatched,1);
  await tick();assert.equal(await dispatch(),null);
  assert.equal((await change(second)).run.outcome,"duplicate");
  assert.equal(second.runPhase,'completed');
  assert.equal(second.notices[0].staffTaskId,first.notices[0].staffTaskId);
  assert.ok(second.missingInvoice.staffTaskId);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoices')).rows[0].n,0);
  assert.equal((await scope(B,x=>x.query('SELECT * FROM smart_task_record_effect_receipts'))).rows.length,0);
  // Safe migration runner repeats earlier migrations; old/new policies must coexist.
  await db.query(readMigration('0061_smart_task_effect_receipts'));
  await db.query(readMigration('0070_smart_task_record_effects'));
  assert.equal((await read()).missingInvoice.staffTaskId,second.missingInvoice.staffTaskId);
  const paused=await changeTenantJobCompletionSettings(pool,settings,{action:'pause',expectedRevision:second.revision,confirmed:true});
  assert.equal(await dispatch(),null);
  assert.equal(paused.state,'paused');assert.equal((await read()).state,'paused');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,2);
  await assert.rejects(changeTenantJobCompletionSettings(pool,settings,{action:'pause',expectedRevision:second.revision,confirmed:true}),/conflict/);
  await assert.rejects(change(second),/conflict/);
  await db.query("DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",[U,A]);
  await assert.rejects(read(),/forbidden/);
  await assert.rejects(db.query(readMigration('0070_smart_task_record_effects','down')),/Record effects|record effect|nonempty/i);
  await db.query('ROLLBACK');
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await pool.end();await db.end();await scratch.drop();}
});
