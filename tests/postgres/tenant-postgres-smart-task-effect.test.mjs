import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createServiceInvoice } from '../../server/modules/business/service-invoice-store.mjs';
import { ensureOverdueReviewTask, OVERDUE_REVIEW_TITLE } from '../../server/modules/business/overdue-review-task.mjs';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const migration='0061_smart_task_effect_receipts';
const run=n=>String(n).repeat(64);

test('overdue review effect commits one canonical staff task with tenant-scoped receipt', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(), admin=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:4});
 const legacy='smart_task_legacy_'+process.pid+'_'+Date.now().toString(36);
 let legacyCreated=false;
 async function asLegacy(work){
  await admin.query('SET ROLE '+legacy);
  try{return await work();}catch(error){await admin.query('ROLLBACK');throw error;}finally{await admin.query('RESET ROLE');}
 }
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
  await assert.rejects(scope(A,db=>db.query('SELECT id FROM public.staff_tasks')),{code:'42501'});
  // Non-superuser legacy DATABASE_URL role owns the existing staff task table.
  await admin.query('CREATE ROLE '+legacy+' NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE');
  legacyCreated=true;
  await admin.query('GRANT USAGE,CREATE ON SCHEMA public TO '+legacy);
  await admin.query('GRANT REFERENCES ON companies,users TO '+legacy);
  await admin.query('GRANT EXECUTE ON FUNCTION public.business_actor_role(uuid,text) TO '+legacy);
  await admin.query('ALTER TABLE public.staff_tasks OWNER TO '+legacy);
  const migrate=kind=>asLegacy(()=>admin.query(readMigration(migration,kind)));
  // Reject broad privileges rather than accidentally permitting unrelated access.
  await asLegacy(()=>admin.query('GRANT SELECT ON public.staff_tasks TO desk_app'));
  await assert.rejects(migrate(),/Unexpected broad desk_app staff_tasks privileges/);
  await asLegacy(()=>admin.query('REVOKE SELECT ON public.staff_tasks FROM desk_app'));
  await migrate();
  // A FORCE RLS-protected table cannot be inspected by its non-bypass owner
  // with row_security=off, even when empty. Never relax RLS for rollback.
  await assert.rejects(migrate('down'),{code:'42501'});
  await admin.query(readMigration(migration,'down'));
  await assert.rejects(scope(A,db=>db.query('SELECT id FROM public.staff_tasks')),{code:'42501'});
  await migrate();
  // Role drift cannot silently replace the application policy.
  await assert.rejects(admin.query(readMigration(migration)),/Unexpected staff_tasks policy or legacy migration role/);
  await admin.query('ROLLBACK');
  await asLegacy(async()=>{
   const inserted=(await admin.query("INSERT INTO staff_tasks(company_id,kind,title,description) VALUES($1,'technician','Legacy task','legacy') RETURNING id",[A])).rows[0].id;
   assert.equal((await admin.query("UPDATE staff_tasks SET status='done' WHERE id=$1 RETURNING status",[inserted])).rows[0].status,'done');
   assert.equal((await admin.query('SELECT description FROM staff_tasks WHERE id=$1',[inserted])).rows[0].description,'legacy');
   await admin.query('DELETE FROM staff_tasks WHERE id=$1',[inserted]);
  });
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
  const effect=(co,actor,n)=>scope(co,db=>ensureOverdueReviewTask(db,co,actor,run(n)));
  await assert.rejects(effect(A,'a-member',1),/authorization denied/);
  await assert.rejects(scope(B,db=>ensureOverdueReviewTask(db,A,'a-owner',run(1))),/authorization denied/);
  assert.equal((await effect(B,'b-owner',1)).status,'no_overdue');
  // A successful effect inside a failed transaction must not leave either row.
  await assert.rejects(scope(A,async db=>{
   assert.equal((await ensureOverdueReviewTask(db,A,'a-owner',run(2))).status,'created');
   throw Error('synthetic rollback');
  }),/synthetic rollback/);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,0);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,0);
  const results=await Promise.all([effect(A,'a-owner',3),effect(A,'a-owner',4)]);
  assert.deepEqual(results.map(r=>r.status).sort(),['created','existing']);
  assert.equal(results[0].staffTaskId,results[1].staffTaskId);
  const taskId=results[0].staffTaskId;
  await admin.query("INSERT INTO staff_tasks(company_id,kind,title) VALUES($1,'staff','Unrelated internal task')",[A]);
  assert.deepEqual((await scope(A,db=>db.query('SELECT id FROM staff_tasks'))).rows,[{id:taskId}]);
  assert.deepEqual((await scope(B,db=>db.query('SELECT id FROM staff_tasks'))).rows,[]);
  assert.deepEqual((await scope(B,db=>db.query('SELECT staff_task_id FROM smart_task_effect_receipts'))).rows,[]);
  await assert.rejects(scope(A,db=>db.query("INSERT INTO staff_tasks(company_id,kind,title) VALUES($1,'staff',$2)",[B,OVERDUE_REVIEW_TITLE])),{code:'42501'});
  await assert.rejects(scope(A,db=>db.query("INSERT INTO staff_tasks(company_id,kind,title) VALUES($1,'staff','Not an overdue review')",[A])),{code:'42501'});
  await assert.rejects(scope(A,db=>db.query("UPDATE staff_tasks SET status='done' WHERE id=$1",[taskId])),{code:'42501'});
  // Populated reapply preserves the canonical effect and legacy access.
  await migrate();
  assert.equal((await effect(A,'a-owner',5)).staffTaskId,taskId);
  await admin.query("DELETE FROM user_company_memberships WHERE user_id='a-owner' AND company_id=$1",[A]);
  await assert.rejects(effect(A,'a-owner',5),/authorization denied/);
  await assert.rejects(migrate('down'),{code:'42501'});
  await assert.rejects(admin.query(readMigration(migration,'down')),{code:'55000'});
  await admin.query('ROLLBACK');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM smart_task_effect_receipts')).rows[0].n,1);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM staff_tasks')).rows[0].n,2);
 }finally{
  await pool.end();await admin.end();await scratch.drop();
  if(legacyCreated){const cleanup=new pg.Client({connectionString:process.env.TEST_DATABASE_URL||process.env.TENANT_PG_INTEGRATION_URL});await cleanup.connect();try{await cleanup.query('DROP ROLE '+legacy);}finally{await cleanup.end();}}
 }
});
