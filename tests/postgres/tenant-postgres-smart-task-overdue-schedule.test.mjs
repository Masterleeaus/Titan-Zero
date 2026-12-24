import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createServiceInvoice } from '../../server/modules/business/service-invoice-store.mjs';
import { createDefinitionStore } from '../../server/workforce/smart-tasks/definition-store.ts';
import { initializeTenantOverdueSchedule, tickTenantOverdueSchedule } from '../../server/workforce/smart-tasks/tenant-overdue-schedule.ts';
import { getTemplate } from '../../server/workforce/smart-tasks/templates.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const migration='candidates/smart_task_effect_receipts';


test('native calendar tick recovers canonical overdue workflow and preserves activation boundaries', {skip:!enabled}, async()=>{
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
  for(const m of ['0058_smart_task_definitions','0059_smart_task_run_claims','0060_smart_task_calendar_cursors',migration]) await admin.query(readMigration(m));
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
  // Simulate an existing activation before a scheduler outage; no production clock change.
  await admin.query("UPDATE smart_task_heads SET updated_at=now()-interval '3 days',state='paused',revision=3 WHERE task_id=$1",[template.id]);
  await admin.query("UPDATE smart_task_heads SET updated_at=now()-interval '3 days',state='active',revision=4 WHERE task_id=$1",[template.id]);
  for(const co of [A,B]) activations.set(co,{version:template.version,headRevision:4});
  const now=Number((await admin.query("SELECT floor(extract(epoch FROM now())*1000)::bigint::text AS ms")).rows[0].ms);
  const deps={pool,now:()=>now,authorize:async()=>true};
  const init=(co,extra={})=>initializeTenantOverdueSchedule(co,activations.get(co),'Australia/Melbourne',{...deps,...extra});
  const tick=(co,extra={})=>tickTenantOverdueSchedule(co,{...deps,...extra});
  assert.equal((await tick(A)).status,'inactive');
  await assert.rejects(init(A,{authorize:async()=>false}),/authorization_denied/);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_calendar_cursors')).rows[0].n,0);
  const initial=await init(A);
  assert.deepEqual(await init(A),initial);
  await init(B);
  await assert.rejects(initializeTenantOverdueSchedule(A,activations.get(A),'UTC',deps),/timezone already pinned/);
  await assert.rejects(tick(A,{authorize:async()=>false}),/authorization_denied/);
  const completed=await tick(A);
  assert.equal(completed.status,'advanced');
  assert.equal(completed.watermark,now);
  assert.ok(completed.processed>=2);
  assert.equal((await tick(A)).status,'current');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,1);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,1);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM smart_task_run_claims WHERE company_id=$1 AND phase='completed'",[A])).rows[0].n,completed.processed);
  const empty=await tick(B);
  assert.equal(empty.status,'advanced');
  assert.ok(empty.processed>=2);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,1);
  await scope(B,async db=>{
   const store=createDefinitionStore(db);
   const active=await store.current(B,template.id);
   await store.move(B,template.id,active.head.revision,'paused');
  });
  assert.equal((await tick(B)).status,'inactive');
  const old=activations.get(B);
  await scope(B,async db=>{
   const store=createDefinitionStore(db);
   const paused=await store.current(B,template.id);
   const resumed=await store.move(B,template.id,paused.head.revision,'active');
   activations.set(B,{version:resumed.currentVersion,headRevision:resumed.revision});
  });
  assert.equal(await initializeTenantOverdueSchedule(B,old,'Australia/Melbourne',deps),null);
  assert.equal((await tick(B)).status,'inactive');
  const fresh=await init(B);
  assert.ok(fresh.watermark>=now);
  assert.equal(fresh.revision,1);
  await admin.query("DELETE FROM user_company_memberships WHERE user_id='a-owner' AND company_id=$1",[A]);
  await assert.rejects(tick(A),/authorization_denied/);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,1);
 }finally{await pool.end();await admin.end();await scratch.drop();}
});
