import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';
import { createServiceInvoice, recordServicePayment } from '../../server/modules/business/service-invoice-store.mjs';
import { inspectOverdueServiceInvoices } from '../../server/modules/business/service-invoice-overdue.mjs';
import { createBusinessActionPort } from '../../server/workforce/smart-tasks/business-actions.ts';
import { runSmartTask, createMemoryRunClaims } from '../../server/workforce/smart-tasks/runner.ts';
import { instantiateTemplate } from '../../server/workforce/smart-tasks/templates.ts';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';

test('overdue Smart Task reads canonical invoice balances in real tenant transactions without model calls', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}), pool=new pg.Pool({connectionString:scratch.url});
 try{
  await db.connect();
  await ensureRestrictedRole(db);
  await db.query('CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL)');
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  for(const m of ['0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals']) await db.query(readMigration(m));
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const customers=new Map();
  for(const co of [A,B]) customers.set(co,(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Synthetic customer') RETURNING id",[co])).rows[0].id);
  const clock=(await db.query("SELECT now()-interval '2 days' AS past,now()+interval '2 days' AS future")).rows[0];
  async function invoice(co,currency,total,dueAt,issued=true){
   const customer=customers.get(co);
   const q=(await db.query('INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,$3,0,$3,$4) RETURNING id',[co,customer,total,currency])).rows[0].id;
   const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Synthetic job','draft',$3,$4) RETURNING id",[co,customer,total,currency])).rows[0].id;
   await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
   await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
   await db.query('UPDATE estimates SET work_order_id=$2 WHERE id=$1',[q,j]);
   await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
   const created=await scope(co,t=>createServiceInvoice(t,co,q,dueAt));
   assert.equal(created.created,true);
   // Seed a historical issuance in this disposable database, respecting all
   // invoice constraints and immutable snapshot triggers. No production clock change.
   if(issued) await db.query("UPDATE service_invoices SET status='sent',issued_at=now()-interval '3 days' WHERE id=$1",[created.invoice.id]);
   return created.invoice.id;
  }
  const unpaid=await invoice(A,'AUD',11000,clock.past);
  const partial=await invoice(A,'AUD',8000,clock.past);
  await invoice(A,'USD',2000,clock.past);
  await invoice(A,'AUD',9000,clock.future);
  await invoice(A,'AUD',9000,null);
  await invoice(A,'AUD',9000,clock.past,false);
  const paid=await invoice(A,'AUD',1000,clock.past);
  const voided=await invoice(A,'AUD',1000,clock.past);
  await db.query("UPDATE service_invoices SET status='void' WHERE id=$1",[voided]);
  const pay=(id,amount,key)=>scope(A,t=>recordServicePayment(t,A,id,{amountCents:amount,currency:'AUD',method:'cash',idempotencyKey:key,
   receivedOn:'2026-12-18',reference:key,evidenceNote:'Cash receipt checked',confirmedReceived:true},'owner-a'));
  await pay(partial,3000,'partial-receipt');
  await pay(paid,1000,'full-receipt');
  await invoice(B,'USD',99000,clock.future);
  const expected={count:3,byCurrency:[{currency:'AUD',count:2,outstandingCents:16000},{currency:'USD',count:1,outstandingCents:2000}]};
  assert.deepEqual(await scope(A,t=>inspectOverdueServiceInvoices(t,A)),expected);
  assert.deepEqual(await scope(B,t=>inspectOverdueServiceInvoices(t,B)),{count:0,byCurrency:[]});
  await assert.rejects(scope(B,t=>inspectOverdueServiceInvoices(t,A)),/scope mismatch/);
  await assert.rejects(inspectOverdueServiceInvoices(db,A),/scope mismatch/);
  const actions=createBusinessActionPort({withAuthorizedRead(req,read){
   assert.equal(req.companyId,B);
   return scope(B,read);
  }});
  const task={...instantiateTemplate('overdue-invoice-check',{companyId:B,ownerUserId:'synthetic-owner'}),state:'active'};
  const before=await db.query('SELECT id,status,paid_cents FROM service_invoices ORDER BY id');
  const receipt=await runSmartTask(task,{kind:'schedule',ref:'slot-1',facts:{companyId:B}},{actions,claims:createMemoryRunClaims(),now:()=>1000});
  assert.equal(receipt.receipt.outcome,'completed');
  assert.equal(receipt.receipt.reason,'stopped_at_stop-none');
  assert.equal(receipt.receipt.aiCalls,0);
  assert.deepEqual((await db.query('SELECT id,status,paid_cents FROM service_invoices ORDER BY id')).rows,before.rows);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments')).rows[0].n,2);
  assert.ok(unpaid);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
