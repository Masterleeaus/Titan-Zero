// Finance Administration reads on canonical records (#489), against a disposable PostgreSQL database.
// invoices.list, invoices.get and payments.list go through the workforce read tools to service_invoices and
// service_invoice_payments, tenant-pinned by withTenant on the restricted desk_app role.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createServiceInvoice, recordServicePayment } from '../../server/modules/business/service-invoice-store.mjs';
import { createCanonicalFinanceReadStore } from '../../server/workforce/tools/canonical-finance-read-store.ts';
import { createReadToolSpecs } from '../../server/workforce/tools/read-handlers.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';

test('finance read tools return only the pinned company’s canonical invoices and payments', {skip:!enabled}, async()=>{
 const scratch=await createScratchDatabase(), admin=new pg.Client({connectionString:scratch.url});
 const pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await admin.connect();
  await ensureRestrictedRole(admin);
  await admin.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for(const m of ['0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals','0050_business_api_authority']) await admin.query(readMigration(m));
  await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  async function invoice(co,name,cents,dueOffset,issueOffset=-3){
   const client=(await admin.query('INSERT INTO clients(company_id,name) VALUES($1,$2) RETURNING id',[co,name])).rows[0].id;
   const q=(await admin.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,$3,0,$3,'AUD') RETURNING id",[co,client,cents])).rows[0].id;
   const j=(await admin.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',$3,'AUD') RETURNING id",[co,client,cents])).rows[0].id;
   await admin.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
   await admin.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
   await admin.query('UPDATE estimates SET work_order_id=$2 WHERE id=$1',[q,j]);
   await admin.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
   const due=(await admin.query('SELECT now()+make_interval(days=>$1) AS due',[dueOffset])).rows[0].due;
   const created=await scope(co,db=>createServiceInvoice(db,co,q,due));
   await admin.query("UPDATE service_invoices SET status='sent',issued_at=now()+make_interval(days=>$2) WHERE id=$1",[created.invoice.id,issueOffset]);
   return created.invoice.id;
  }
  const late=await invoice(A,'Late customer',10000,-2);
  const newerOverdue=await invoice(A,'Newer overdue customer',6000,-1,-1);
  const current=await invoice(A,'Current customer',5000,10);
  const other=await invoice(B,'Other company',7000,-2);
  const paid=await scope(A,db=>recordServicePayment(db,A,current,{amountCents:1500,currency:'AUD',method:'bank_transfer',idempotencyKey:'pay-1',receivedOn:'2026-12-18',reference:'bank-entry-1',evidenceNote:'Matched cleared funds',confirmedReceived:true},'alice'));
  assert.equal(paid.created,true);

  const unavailable={async listBookings(){throw Error('no bookings');},async getBooking(){throw Error('no bookings');}};
  const store=createCanonicalFinanceReadStore({pool,bookings:unavailable,appRole:'desk_app'});
  const tools=Object.fromEntries(createReadToolSpecs(store).map(spec=>[spec.id,spec.run]));

  const listA=await tools['invoices.list'](A,{});
  assert.deepEqual(listA.rows.map(r=>r.id).sort(),[late,current,newerOverdue].sort());
  const byId=Object.fromEntries(listA.rows.map(r=>[r.id,r]));
  assert.equal(byId[late].customerName,'Late customer');
  assert.equal(byId[late].total,'100.00');
  assert.equal(byId[late].outstanding,'100.00');
  assert.equal(byId[late].status,'sent');
  assert.equal(byId[current].status,'partial');
  assert.equal(byId[current].outstanding,'35.00');

  const overdue=await tools['invoices.list'](A,{status:'overdue'});
  assert.deepEqual(overdue.rows.map(r=>r.id),[late,newerOverdue]);
  const overdueFirst=await tools['invoices.list'](A,{status:'overdue',limit:1});
  assert.deepEqual(overdueFirst.rows.map(r=>r.id),[late]);
  assert.equal(overdueFirst.truncated,true);
  assert.deepEqual((await tools['invoices.list'](A,{status:'partial'})).rows.map(r=>r.id),[current]);
  assert.deepEqual((await tools['invoices.list'](A,{status:'paid'})).rows,[]);

  assert.equal((await tools['invoices.get'](A,{id:late})).found,true);
  assert.deepEqual(await tools['invoices.get'](A,{id:other}),{found:false,row:null});

  const paymentsA=await tools['payments.list'](A,{});
  assert.equal(paymentsA.rows.length,1);
  assert.equal(paymentsA.rows[0].invoiceId,current);
  assert.equal(paymentsA.rows[0].amount,'15.00');
  assert.equal(paymentsA.rows[0].type,'bank_transfer');
  assert.deepEqual((await tools['payments.list'](A,{status:'failed'})).rows,[]);

  const listB=await tools['invoices.list'](B,{});
  assert.deepEqual(listB.rows.map(r=>r.id),[other]);
  assert.deepEqual((await tools['payments.list'](B,{})).rows,[]);

  // A company id in the input is refused; the company only comes from the caller.
  await assert.rejects(tools['invoices.list'](A,{companyId:B}));
  // Reads change nothing.
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM service_invoices')).rows[0].n,4);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM service_invoice_payments')).rows[0].n,1);
 }finally{await pool.end();await admin.end();await scratch.drop();}
});
