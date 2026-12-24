import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createServiceInvoice } from '../../server/modules/business/service-invoice-store.mjs';
import { createDefinitionStore } from '../../server/workforce/smart-tasks/definition-store.ts';
import { runTenantOverdueReview } from '../../server/workforce/smart-tasks/tenant-overdue-runner.ts';
import { overdueDefinition } from '../../server/workforce/smart-tasks/overdue-configuration.ts';
import { getTemplate } from '../../server/workforce/smart-tasks/templates.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const migration='candidates/smart_task_effect_receipts';


test('native durable overdue runner commits one staff task with no model and denies revoked access', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(), admin=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await admin.connect();
  await ensureRestrictedRole(admin);
  await admin.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0050_business_api_authority']) await admin.query(readMigration(m));
  await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await admin.query("INSERT INTO users(id) VALUES('a-owner'),('a-member'),('b-owner')");
  await admin.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-member',$1,'member'),('b-owner',$2,'owner')",[A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  for(const m of ['candidates/smart_task_definitions','candidates/smart_task_run_claims',migration]) await admin.query(readMigration(m));
  async function invoice(co){
   const client=(await admin.query("INSERT INTO clients(company_id,name) VALUES($1,'Synthetic') RETURNING id",[co])).rows[0].id;
   const q=(await admin.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,1000,0,1000,'AUD') RETURNING id",[co,client])).rows[0].id;
   const j=(await admin.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',1000,'AUD') RETURNING id",[co,client])).rows[0].id;
   await admin.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
   await admin.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
   await admin.query('UPDATE estimates SET work_order_id=$2 WHERE id=$1',[q,j]);
   await admin.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
   const due=(await admin.query("SELECT now()-interval '2 days' AS due")).rows[0].due;
   const result=await scope(co,db=>createServiceInvoice(db,co,q,due));
   await admin.query("UPDATE service_invoices SET status='sent',issued_at=now()-interval '3 days' WHERE id=$1",[result.invoice.id]);
  }
  await invoice(A);
  const template=getTemplate('overdue-invoice-check');
  const activations=new Map();
  for(const [co,owner] of [[A,'a-owner'],[B,'b-owner']]){
   await scope(co,async db=>{
    const store=createDefinitionStore(db);
    const draft=await store.create(co,owner,template);
    const active=await store.move(co,template.id,draft.revision,'active');
    assert.equal(active.state,'active');
    activations.set(co,{version:active.currentVersion,headRevision:active.revision});
   });
  }
  const now=Date.now(), slot=(delta=0)=>'schedule:'+new Date(now-delta).toISOString();
  const deps={pool,now:()=>now,authorize:async()=>true};
  const execute=(co,ref=slot(),extra={},activation=activations.get(co))=>runTenantOverdueReview(co,ref,activation,{...deps,...extra});
  await assert.rejects(execute(A,'schedule:not-a-date'),/invalid_slot/);
  await assert.rejects(execute(A,slot(-1000)),/invalid_slot/);
  await assert.rejects(execute(A,slot(32*86400000)),/invalid_slot/);
  await assert.rejects(execute(A,slot(),{authorize:async()=>false}),/authorization_denied/);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_run_claims')).rows[0].n,0);
  const results=await Promise.all([execute(A),execute(A)]);
  assert.deepEqual(results.map(r=>r.receipt.outcome).sort(),['completed','duplicate']);
  const completed=results.find(r=>r.receipt.outcome==='completed').receipt;
  assert.equal(completed.aiCalls,0);
  assert.equal(completed.tokensUsed,0);
  assert.deepEqual(completed.steps.map(s=>[s.stepId,s.status]),[['overdue','done'],['stop-none','skipped'],['task','done']]);
  const checkpoint=await admin.query('SELECT phase,next_step FROM smart_task_run_claims WHERE company_id=$1 AND run_key=$2',[A,completed.runKey]);
  assert.deepEqual(checkpoint.rows,[{phase:'completed',next_step:3}]);
  assert.equal((await execute(A,slot(1000))).receipt.outcome,'completed');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,1);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,1);
  const empty=(await execute(B)).receipt;
  assert.equal(empty.outcome,'completed');
  assert.equal(empty.reason,'stopped_at_stop-none');
  assert.equal(empty.aiCalls,0);
  assert.equal((await scope(B,db=>db.query('SELECT id FROM staff_tasks'))).rows.length,0);
  await assert.rejects(execute(A,slot(2000),{authorize:async req=>req.action!=='staff_tasks.create'}),/authorization_denied/);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM smart_task_run_claims WHERE company_id=$1 AND phase='uncertain'",[A])).rows[0].n,1);
  await admin.query("DELETE FROM user_company_memberships WHERE user_id='a-owner' AND company_id=$1",[A]);
  await assert.rejects(execute(A,slot(3000)),/authorization_denied/);
  await scope(B,async db=>{
   const store=createDefinitionStore(db), active=await store.current(B,template.id);
   await store.move(B,template.id,active.head.revision,'paused');
  });
  await assert.rejects(execute(B,slot(1000)),/definition_not_supported/);
  const old=activations.get(B);
  const before=(await admin.query('SELECT count(*)::int AS n FROM smart_task_run_claims WHERE company_id=$1',[B])).rows[0].n;
  await scope(B,async db=>{
   const store=createDefinitionStore(db), paused=await store.current(B,template.id);
   const resumed=await store.move(B,template.id,paused.head.revision,'active');
   activations.set(B,{version:resumed.currentVersion,headRevision:resumed.revision});
   assert.equal(resumed.currentVersion,old.version);
   assert.notEqual(resumed.revision,old.headRevision);
  });
  await assert.rejects(execute(B,slot(1000),{},old),/activation_mismatch/);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_run_claims WHERE company_id=$1',[B])).rows[0].n,before);
  assert.equal((await execute(B,slot(1000))).receipt.outcome,'completed');
  await invoice(B);
  await scope(B,async db=>{
   const store=createDefinitionStore(db), current=await store.current(B,template.id);
   const paused=await store.move(B,template.id,current.head.revision,'paused');
   const configured=await store.replace(B,'b-owner',paused,overdueDefinition('1.0.1',2));
   const resumed=await store.move(B,template.id,configured.revision,'active');
   activations.set(B,{version:resumed.currentVersion,headRevision:resumed.revision});
  });
  const below=(await execute(B,slot(2000))).receipt;
  assert.equal(below.reason,'stopped_at_stop-none');
  assert.equal((await scope(B,db=>db.query('SELECT id FROM staff_tasks'))).rows.length,0);
  await invoice(B);
  const above=(await execute(B,slot(3000))).receipt;
  assert.equal(above.outcome,'completed');assert.equal(above.aiCalls,0);
  assert.equal((await scope(B,db=>db.query('SELECT id FROM staff_tasks'))).rows.length,1);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,2);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,2);
 }finally{await pool.end();await admin.end();await scratch.drop();}
});
