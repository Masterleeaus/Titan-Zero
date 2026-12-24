// Mounted receipt reversal acceptance (#1115, #684); disposable PostgreSQL only.
// Production business routes over HTTP with real JWTs, RLS, triggers and audit.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {seedPaidPlan} from './paid-plan-fixture.mjs';

assert.ok(enabled,'Disposable PostgreSQL opt-in required');
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const scratch=await createScratchDatabase(), db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();
 await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
 action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha Cleaning'),($2,'Beta')",[A,B]);
 // Production parity with 0041a: desk_app reads only its own company row.
 await db.query(`ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
  CREATE POLICY companies_tenant_boundary ON public.companies FOR SELECT TO desk_app USING (id=NULLIF(current_setting('app.company_id',true),'')::uuid);
  GRANT SELECT ON public.companies TO desk_app;`);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-member'),('a-admin')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-member',$1,'member'),('a-admin',$1,'admin')",[A,B]);
 // Quotes and invoices are paid features; both test companies hold a current paid plan.
 await seedPaidPlan(db,A,'a-owner');await seedPaidPlan(db,B,'b-owner');
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Private Customer Name') RETURNING id",[A])).rows[0].id;
 const quotes=[];
 for(let n=0;n<1;n++){
  const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Completed job','draft',16500,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const q=(await db.query("INSERT INTO estimates(company_id,client_id,currency,subtotal_cents,tax_cents,total_cents) VALUES($1,$2,'AUD',15000,1500,16500) RETURNING id",[A,customer])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[q,j]);
  await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
  quotes.push(q);
 }
 for(const m of ['0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots','0078_service_payment_methods','0097_service_invoice_payment_reversals'])await db.query(readMigration(m));
 // Reapplying 0097 changes nothing.
 await db.query(readMigration('0097_service_invoice_payment_reversals'));
 process.env.DATABASE_URL=scratch.url;
 delete process.env.AUTH_DATABASE_URL;
 delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';
 process.env.JWT_SECRET='disposable-business-http-test-secret';
 process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');
 pool=database.pool;authPool=database.authPool;
 const {createCanonicalFinanceReadStore}=await import('../../../server/workforce/tools/canonical-finance-read-store.ts');
 const {createReadToolSpecs}=await import('../../../server/workforce/tools/read-handlers.ts');
 const finance=createCanonicalFinanceReadStore({pool,bookings:{async listBookings(){throw Error('unused');},async getBooking(){throw Error('unused');}},appRole:'desk_app'});
 const financeRead=Object.fromEntries(createReadToolSpecs(finance).map(s=>[s.id,s.run]));
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const base='http://127.0.0.1:'+server.address().port;
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),admin=token('a-admin',A),other=token('b-owner',B),member=token('a-member',A);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(base+'/api/desk/business'+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return expected===200?result.data:result;
 }
 const pay=(key,amountCents)=>({amountCents,currency:'AUD',method:'bank_transfer',idempotencyKey:key,receivedOn:'2026-12-22',reference:'bank-'+key,evidenceNote:'Matched cleared funds',confirmedReceived:true});
 const reverse=(key,reason='Transfer bounced')=>({idempotencyKey:key,reason,confirmedReversal:true});

 const invoice=(await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{})).invoice, ip='/invoices/'+invoice.id;
 await call('PATCH',ip+'/status',owner,{action:'issue'});
 const first=await call('POST',ip+'/payments',owner,pay('pay-1',6000));
 const second=await call('POST',ip+'/payments',owner,pay('pay-2',10500));
 assert.equal(second.invoice.status,'paid');
 assert.deepEqual((await financeRead['payments.list'](A,{status:'completed'})).rows.map(r=>r.id).sort(),[first.paymentId,second.paymentId].sort());
 assert.deepEqual((await financeRead['payments.list'](B,{})).rows,[]);
 const rp=id=>ip+'/payments/'+id+'/reverse';

 // Only the owner reverses; other companies and roles cannot, and a bad request writes nothing.
 await call('POST',rp(second.paymentId),admin,reverse('admin-try'),403);
 await call('POST',rp(second.paymentId),member,reverse('member-try'),403);
 await call('POST',rp(second.paymentId),other,reverse('other-try'),404);
 await call('POST',rp(second.paymentId),undefined,reverse('anon-try'),401);
 await call('POST',rp(second.paymentId),owner,{idempotencyKey:'no-confirm',reason:'x'},400);
 await call('POST',rp(second.paymentId),owner,{...reverse('blank'),reason:'   '},400);
 await call('POST',ip+'/payments/'+invoice.id+'/reverse',owner,reverse('not-a-receipt'),404);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payment_reversals')).rows[0].n,0);

 // The owner reverses the second receipt: the balance and status go back, the receipt stays.
 const done=await call('POST',rp(second.paymentId),owner,reverse('rev-1'));
 assert.equal(done.created,true);assert.equal(done.paymentId,second.paymentId);
 assert.equal(done.invoice.paidCents,6000);assert.equal(done.invoice.status,'partial');assert.equal(done.invoice.paidAt,null);
 // An exact retry returns the saved reversal; the same key for something else conflicts.
 const replay=await call('POST',rp(second.paymentId),owner,reverse('rev-1'));
 assert.equal(replay.created,false);assert.equal(replay.reversalId,done.reversalId);
 assert.equal((await call('POST',rp(first.paymentId),owner,reverse('rev-1'),409)).code,'REVERSAL_KEY_CONFLICT');
 assert.equal((await call('POST',rp(second.paymentId),owner,reverse('rev-2'),409)).code,'RECEIPT_ALREADY_REVERSED');
 // Retrying the reversed receipt's own key does not bring it back.
 const reversedRetry=await call('POST',ip+'/payments',owner,pay('pay-2',10500),409);
 assert.equal(reversedRetry.code,'RECEIPT_REVERSED');assert.equal(reversedRetry.paymentOutcome,'recorded_then_reversed');
 const mismatchedRetry=await call('POST',ip+'/payments',owner,pay('pay-2',10499),409);
 assert.equal(mismatchedRetry.error,'Business record conflict');assert.equal(Object.hasOwn(mismatchedRetry,'paymentOutcome'),false);
 const actorRetry=await call('POST',ip+'/payments',admin,pay('pay-2',10500),409);
 assert.equal(actorRetry.error,'Business record conflict');assert.equal(Object.hasOwn(actorRetry,'paymentOutcome'),false);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments')).rows[0].n,2);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record' AND company_id=$1",[A])).rows[0].n,2);

 const history=await call('GET',ip+'/payments',owner);
 assert.equal(history.evidence,'recorded');assert.equal(history.paidCents,6000);assert.equal(history.receiptCount,2);
 const shown=history.receipts.find(r=>r.id===second.paymentId);
 assert.equal(shown.reversal.reason,'Transfer bounced');assert.equal(shown.reversal.reversedBy,'a-owner');
 assert.equal(history.receipts.find(r=>r.id===first.paymentId).reversal,null);
 const effective=(await financeRead['payments.list'](A,{})).rows;
 assert.deepEqual(effective.map(r=>r.id),[first.paymentId]);assert.equal(effective[0].amount,'60.00');
 assert.deepEqual((await financeRead['payments.list'](A,{status:'completed'})).rows.map(r=>r.id),[first.paymentId]);
 assert.deepEqual((await financeRead['payments.list'](A,{status:'refunded'})).rows,[]);
 assert.equal((await financeRead['invoices.get'](A,{id:invoice.id})).row.outstanding,'105.00');

 // A new receipt can be recorded against the reopened balance; then the others are reversed too.
 const third=await call('POST',ip+'/payments',owner,pay('pay-3',5000));
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments')).rows[0].n,3);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record' AND company_id=$1",[A])).rows[0].n,3);
 assert.equal(third.invoice.paidCents,11000);
 const both=await call('POST',rp(first.paymentId),owner,reverse('rev-3','Entered against the wrong invoice'));
 assert.equal(both.invoice.paidCents,5000);assert.equal(both.invoice.status,'partial');
 const last=await call('POST',rp(third.paymentId),owner,reverse('rev-4','Duplicate entry'));
 assert.equal(last.invoice.paidCents,0);assert.equal(last.invoice.status,'sent');
 assert.deepEqual((await financeRead['payments.list'](A,{})).rows,[]);
 assert.deepEqual((await financeRead['payments.list'](A,{status:'completed'})).rows,[]);
 const finalHistory=await call('GET',ip+'/payments',owner);
 assert.equal(finalHistory.receiptCount,3);assert.equal(finalHistory.paidCents,0);
 assert.equal(finalHistory.receipts.filter(r=>r.reversal!==null).length,3);
 // With nothing counted as paid, the invoice can be voided.
 assert.equal((await call('PATCH',ip+'/status',owner,{action:'void'})).status,'void');

 // The database keeps reversals append-only and tenant pinned.
 await assert.rejects(db.query('DELETE FROM service_invoice_payment_reversals'),/append-only/);
 await assert.rejects(db.query("UPDATE service_invoice_payment_reversals SET reason='changed'"),/append-only/);
 await db.query('BEGIN');
 await db.query('SET LOCAL ROLE desk_app');
 await db.query("SELECT set_config('app.company_id',$1,true)",[B]);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payment_reversals')).rows[0].n,0);
 await assert.rejects(db.query('DELETE FROM service_invoice_payment_reversals'),/permission denied/);
 await db.query('ROLLBACK');

 // Audit: one receipt per real reversal, none for the retry or refusals.
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.reverse' AND company_id=$1",[A])).rows[0].n,3);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.reverse' AND user_id<>'a-owner'")).rows[0].n,0);

 // Rollback refuses while reversals exist.
 await assert.rejects(db.query(readMigration('0097_service_invoice_payment_reversals','down')),/0097 down refused/);
 console.log('INVOICE_RECEIPT_REVERSALS_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
