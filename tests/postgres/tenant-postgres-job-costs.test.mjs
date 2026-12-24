import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {getJobFinancialSummary,saveJobCosts} from '../../server/modules/business/job-financial-summary.mjs';
import {businessHandler,BusinessHttpError} from '../../server/modules/business/business-http.mjs';
import {createServiceInvoice,changeServiceInvoice,recordServicePayment} from '../../server/modules/business/service-invoice-store.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const costs=labour=>({labour,materials:0,equipment:0,transport:0,overhead:0,other:0});
test('canonical job cost assessment, finance read, audit, version race and two-company isolation',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 await db.connect();
 try{
  await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  for(const m of ['0014_workforce_tool_tables','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals','0050_business_api_authority','0051_quote_price_snapshots','0064_job_cost_assessments'])await db.query(readMigration(m));
  await db.query(readMigration('0064_job_cost_assessments'));
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('alice'),('bob'),('carol')");
  await db.query("INSERT INTO user_company_memberships VALUES('alice',$1,'owner'),('bob',$2,'owner'),('carol',$1,'member')",[A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',11000,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const quote=(await db.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,10000,1000,11000,'AUD') RETURNING id",[A,customer])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[quote]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[quote,job]);
  await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[job]);
  const created=await scope(A,c=>createServiceInvoice(c,A,quote));
  const invoice=created.invoice.id;
  await scope(A,c=>changeServiceInvoice(c,A,invoice,'issue'));
  await scope(A,c=>recordServicePayment(c,A,invoice,{amountCents:4400,currency:'AUD',method:'bank_transfer',idempotencyKey:'pay-1',receivedOn:'2026-12-18',reference:'bank-entry-1',evidenceNote:'Matched cleared funds',confirmedReceived:true},'alice'));
  const read=()=>scope(A,c=>getJobFinancialSummary(c,A,job));
  const initial=await read();
  assert.deepEqual([initial.soldExTax,initial.billedExTax,initial.collectedGross,initial.actualTotal],[10000,10000,4400,null]);
  const payload={currency:'AUD',expectedVersion:0,estimated:costs(8000),actual:costs(12000)};
  async function save(co,actor,body){
   const res={code:0,body:null,status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   const handler=businessHandler({transact:scope,parse:()=>body,run:async(c,company,input)=>{
    const result=await saveJobCosts(c,company,job,input);
    if(result?.conflict)throw new BusinessHttpError(409,'Job costs changed');
    return result;
   },action:'business.job.cost_assessment',resource:data=>data.jobId});
   await handler({user:{id:actor,companyId:co}},res);
   return res;
  }
  assert.equal((await save(A,'carol',payload)).code,403);
  assert.equal((await save(B,'bob',payload)).code,404);
  assert.equal(await scope(B,c=>getJobFinancialSummary(c,B,job)),null);
  const first=await save(A,'alice',payload);
  assert.equal(first.code,200);assert.equal(first.body.data.grossContribution,-2000);assert.equal(first.body.data.variance,4000);
  assert.deepEqual(first.body.data.varianceByBucket,{labour:4000,materials:0,equipment:0,transport:0,overhead:0,other:0});
  const [x,y]=await Promise.all([save(A,'alice',{...payload,expectedVersion:1,actual:costs(7000)}),save(A,'alice',{...payload,expectedVersion:1,actual:costs(9000)})]);
  assert.deepEqual([x.code,y.code].sort(),[200,409]);
  const after=await read();assert.equal(after.version,2);assert.ok([7000,9000].includes(after.actualTotal));
  assert.equal((await scope(B,c=>c.query('SELECT * FROM job_cost_assessments'))).rows.length,0);
  assert.equal((await scope(B,c=>c.query('UPDATE job_cost_assessments SET version=version+1 WHERE work_order_id=$1 RETURNING *',[job]))).rows.length,0);
  await assert.rejects(scope(B,c=>c.query("INSERT INTO job_cost_assessments(company_id,work_order_id,currency) VALUES($1,$2,'AUD')",[A,job])),{code:'42501'});
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.job.cost_assessment'")).rows[0].n,2);
  await db.query(readMigration('0064_job_cost_assessments'));
  assert.equal((await read()).version,2);
  await assert.rejects(db.query(readMigration('0064_job_cost_assessments','down')),/Preserve populated/);await db.query('ROLLBACK');
  assert.equal((await read()).version,2);
  // Only this disposable database is cleared to prove empty rollback and reapply.
  await db.query('DELETE FROM job_cost_assessments');await db.query(readMigration('0064_job_cost_assessments','down'));
  assert.equal((await db.query("SELECT to_regclass('public.job_cost_assessments') AS t")).rows[0].t,null);
  await db.query(readMigration('0064_job_cost_assessments'));assert.equal((await read()).version,0);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
