// Mounted receipt history acceptance (#684); runs only against disposable PostgreSQL.
// Exercises the production business routes over HTTP with real JWTs, RLS and triggers.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {seedPaidPlan,ensurePlanTables} from './paid-plan-fixture.mjs';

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
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-member')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-member',$1,'member')",[A,B]);
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer A') RETURNING id",[A])).rows[0].id;
 // Completed, approved work seeded before the later visit guard; invoices are created over HTTP.
 const quotes=[];
 for(let n=0;n<5;n++){
  const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Completed job','draft',16500,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const q=(await db.query("INSERT INTO estimates(company_id,client_id,currency,subtotal_cents,tax_cents,total_cents) VALUES($1,$2,'AUD',15000,1500,16500) RETURNING id",[A,customer])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[q,j]);
  await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
  quotes.push(q);
 }
 for(const m of ['0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots'])await db.query(readMigration(m));
 process.env.DATABASE_URL=scratch.url;
 delete process.env.AUTH_DATABASE_URL;
 delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';
 process.env.JWT_SECRET='disposable-business-http-test-secret';
 process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');
 pool=database.pool;authPool=database.authPool;
 // The paid check must complete on the transaction client even when the pool
 // contains exactly one connection. A nested pool.query would time out.
 pool.options.max=1;pool.options.connectionTimeoutMillis=1000;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const prefix='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),other=token('b-owner',B),member=token('a-member',A);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(prefix+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return result.data;
 }

 // Creating an invoice needs a current paid plan; a member is refused on role before the plan is checked.
 await ensurePlanTables(db);
 const unpaid=await fetch(prefix+'/quotes/'+quotes[0]+'/invoice',{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:'{}'});
 assert.equal(unpaid.status,402);assert.equal((await unpaid.json()).code,'PAID_PLAN_REQUIRED');
 await call('POST','/quotes/'+quotes[0]+'/invoice',member,{},403);
 await db.query("INSERT INTO plans(name,monthly_price) VALUES('free',0)");
 await db.query("INSERT INTO user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'a-owner',$1,id,'active',now()-interval '1 day',now()+interval '30 days' FROM plans WHERE name='free'",[A]);
 await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 // A positive-price legacy plan is not one of the explicit commercial tiers.
 await db.query("INSERT INTO plans(name,monthly_price) VALUES('legacy-pro',99)");
 const legacy=(await db.query("INSERT INTO user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'a-owner',$1,id,'active',now()-interval '1 day',now()+interval '30 days' FROM plans WHERE name='legacy-pro' RETURNING id",[A])).rows[0].id;
 await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 await db.query("UPDATE user_subscriptions SET status='cancelled' WHERE id=$1",[legacy]);
 const subscription=await seedPaidPlan(db,A,'a-owner');
 for(const status of ['trialing','past_due']){
  await db.query("UPDATE user_subscriptions SET status=$2 WHERE id=$1",[subscription,status]);
  await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 }
 await db.query("UPDATE user_subscriptions SET status='active' WHERE id=$1",[subscription]);
 await db.query("UPDATE user_subscriptions SET current_period_start=now()+interval '1 day' WHERE id=$1",[subscription]);
 await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 await db.query("UPDATE user_subscriptions SET current_period_start=now()-interval '1 day' WHERE id=$1",[subscription]);
 const duplicate=await seedPaidPlan(db,A,'a-owner',{tier:'agent_team',origin:'plugin'});
 await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 await db.query("UPDATE user_subscriptions SET status='cancelled' WHERE id=$1",[duplicate]);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoices')).rows[0].n,0,'refused creation writes nothing');

 // Issue an invoice, record a partial payment, lose the response and replay it, then settle.
 const created=await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{});
 // The deployed 0077 function remains tenant-bound; no table reads are granted.
 assert.equal((await db.query("SELECT has_table_privilege('desk_app','public.user_subscriptions','SELECT') AS allowed")).rows[0].allowed,false);
 await db.query('BEGIN');
 await db.query('SET LOCAL ROLE desk_app');
 await db.query("SELECT set_config('app.company_id',$1,true)",[A]);
 assert.equal((await db.query('SELECT * FROM public.company_ai_commercial_grants($1::uuid)',[A])).rows.length,1);
 await assert.rejects(db.query('SELECT * FROM public.company_ai_commercial_grants($1::uuid)',[B]),{code:'42501'});
 await db.query('ROLLBACK');
 const invoice=created.invoice, ip='/invoices/'+invoice.id;
 const empty=await call('GET',ip+'/payments',owner);
 assert.deepEqual({evidence:empty.evidence,receiptCount:empty.receiptCount,receipts:empty.receipts,paidCents:empty.paidCents},{evidence:'recorded',receiptCount:0,receipts:[],paidCents:0});
 assert.equal((await call('PATCH',ip+'/status',owner,{action:'issue'})).status,'sent');
 const partial={amountCents:6000,currency:'AUD',method:'payid',idempotencyKey:'receipt-partial',receivedOn:'2026-12-18',reference:'bank-entry-1',evidenceNote:'Matched cleared funds',confirmedReceived:true};
 const {confirmedReceived,...incomplete}=partial;
 await call('POST',ip+'/payments',owner,incomplete,400);
 const first=await call('POST',ip+'/payments',owner,partial);
 assert.equal(first.created,true);assert.equal(first.invoice.status,'partial');
 const replay=await call('POST',ip+'/payments',owner,partial);
 assert.equal(replay.created,false);assert.equal(replay.paymentId,first.paymentId);
 const afterPartial=await call('GET',ip+'/payments',owner);
 assert.equal(afterPartial.evidence,'recorded');assert.equal(afterPartial.paidCents,6000);assert.equal(afterPartial.receiptCount,1);
 assert.deepEqual(afterPartial.receipts.map(r=>[r.id,r.amountCents,r.currency,r.method]),[[first.paymentId,6000,'AUD','payid']]);
 assert.deepEqual([afterPartial.receipts[0].receivedOn,afterPartial.receipts[0].reference,afterPartial.receipts[0].evidenceNote,afterPartial.receipts[0].recordedBy],['2026-12-18','bank-entry-1','Matched cleared funds','a-owner']);
 assert.ok(Number.isFinite(Date.parse(afterPartial.receipts[0].recordedAt)));
 assert.equal(JSON.stringify(afterPartial).includes('receipt-partial'),false,'idempotency keys stay server-side');
 // A definitive over-balance refusal leaves no receipt.
 await call('POST',ip+'/payments',owner,{...partial,amountCents:10501,idempotencyKey:'receipt-over'},409);
 const final=await call('POST',ip+'/payments',owner,{...partial,amountCents:10500,method:'bank_transfer',idempotencyKey:'receipt-final'});
 assert.equal(final.invoice.status,'paid');
 const settled=await call('GET',ip+'/payments',owner);
 assert.equal(settled.paidCents,16500);assert.equal(settled.totalCents,16500);
 assert.deepEqual(settled.receipts.map(r=>r.id).sort(),[first.paymentId,final.paymentId].sort());
 assert.equal(settled.receipts.reduce((sum,r)=>sum+r.amountCents,0),16500);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments WHERE invoice_id=$1',[invoice.id])).rows[0].n,2);

 // Tenant, role, authentication and input boundaries.
 await call('GET',ip+'/payments',other,undefined,404);
 await call('GET',ip+'/payments',member,undefined,403);
 await call('GET',ip+'/payments',null,undefined,401);
 for(const path of ['/invoices/not-a-uuid/payments',ip+'/payments?companyId='+B,ip+'/payments?limit=1'])await call('GET',path,owner,undefined,400);

 // A ledger that does not match the balance is reported as unverified, never listed.
 // Only a disposable superuser connection can bypass the balance trigger to model this.
 // The same non-AI business action is also authorized by an explicit Team
 // plugin BYOK grant without provisioning a provider key, budget or live AI.
 await db.query("UPDATE user_subscriptions SET status='cancelled' WHERE id=$1",[subscription]);
 const teamSubscription=await seedPaidPlan(db,A,'a-owner',{tier:'agent_team',origin:'plugin'});
 const second=(await call('POST','/quotes/'+quotes[1]+'/invoice',owner,{})).invoice;
 await call('PATCH','/invoices/'+second.id+'/status',owner,{action:'issue'});
 await db.query('ALTER TABLE service_invoice_payments DISABLE TRIGGER service_invoice_payment_apply');
 await db.query('ALTER TABLE service_invoice_payments DISABLE TRIGGER service_invoice_payment_evidence_guard');
 await db.query("INSERT INTO service_invoice_payments(company_id,invoice_id,amount_cents,currency,method,idempotency_key) VALUES($1,$2,1000,'AUD','cash','orphan')",[A,second.id]);
 await db.query('ALTER TABLE service_invoice_payments ENABLE TRIGGER service_invoice_payment_evidence_guard');
 await db.query('ALTER TABLE service_invoice_payments ENABLE TRIGGER service_invoice_payment_apply');
 const mismatch=await call('GET','/invoices/'+second.id+'/payments',owner);
 assert.deepEqual({evidence:mismatch.evidence,receipts:mismatch.receipts,receiptCount:mismatch.receiptCount,paidCents:mismatch.paidCents},{evidence:'unverified',receipts:null,receiptCount:null,paidCents:0});

 // A fresh write on the mismatched ledger must not append a receipt.
 await call('POST','/invoices/'+second.id+'/payments',owner,{...partial,idempotencyKey:'mismatch-new'},409);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments WHERE invoice_id=$1',[second.id])).rows[0].n,1);

 // Model a historical receipt which matches the balance but lacks evidence.
 // Only the disposable fixture bypasses the 0079 new-evidence guard.
 const third=(await call('POST','/quotes/'+quotes[2]+'/invoice',owner,{})).invoice;
 const tp='/invoices/'+third.id;
 await call('PATCH',tp+'/status',owner,{action:'issue'});
 const saved=await call('POST',tp+'/payments',owner,{...partial,idempotencyKey:'verified-before-legacy'});
 await db.query('ALTER TABLE service_invoice_payments DISABLE TRIGGER service_invoice_payment_evidence_guard');
 await db.query("INSERT INTO service_invoice_payments(company_id,invoice_id,amount_cents,currency,method,idempotency_key) VALUES($1,$2,1000,'AUD','cash','legacy-balanced')",[A,third.id]);
 await db.query('ALTER TABLE service_invoice_payments ENABLE TRIGGER service_invoice_payment_evidence_guard');
 const before=await call('GET',tp+'/payments',owner);
 assert.equal(before.evidence,'unverified');assert.equal(before.paidCents,7000);
 const auditBefore=(await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record'")).rows[0].n;
 const rejected=await fetch(prefix+tp+'/payments',{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({...partial,amountCents:1000,idempotencyKey:'legacy-new'})});
 assert.equal(rejected.status,409);
 const rejection=await rejected.json();
 assert.equal(rejection.code,'PAYMENT_LEDGER_UNVERIFIED');assert.equal(rejection.paymentOutcome,'not_recorded');
 const savedReplay=await call('POST',tp+'/payments',owner,{...partial,idempotencyKey:'verified-before-legacy'});
 assert.equal(savedReplay.created,false);assert.equal(savedReplay.paymentId,saved.paymentId);
 assert.equal((await call('GET',tp+'/payments',owner)).paidCents,7000);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments WHERE invoice_id=$1',[third.id])).rows[0].n,2);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record'")).rows[0].n,auditBefore);

 // Legacy non-ASCII whitespace can pass SQL btrim but is not usable evidence.
 // Keep all constraints and the balance trigger intact; bypass only the new-entry
 // guard on this disposable historical fixture.
 const fourth=(await call('POST','/quotes/'+quotes[3]+'/invoice',owner,{})).invoice;
 const fp='/invoices/'+fourth.id;
 await call('PATCH',fp+'/status',owner,{action:'issue'});
 await db.query('ALTER TABLE service_invoice_payments DISABLE TRIGGER service_invoice_payment_evidence_guard');
 await db.query("INSERT INTO service_invoice_payments(company_id,invoice_id,amount_cents,currency,method,idempotency_key,received_on,payment_reference,evidence_note,recorded_by) VALUES($1,$2,1000,'AUD','cash','legacy-whitespace','2026-12-18',chr(160),'Historical evidence','a-owner')",[A,fourth.id]);
 await db.query('ALTER TABLE service_invoice_payments ENABLE TRIGGER service_invoice_payment_evidence_guard');
 assert.equal((await call('GET',fp+'/payments',owner)).evidence,'unverified');
 const whitespaceRefused=await fetch(prefix+fp+'/payments',{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({...partial,idempotencyKey:'after-whitespace'})});
 assert.equal(whitespaceRefused.status,409);
 assert.equal((await whitespaceRefused.json()).code,'PAYMENT_LEDGER_UNVERIFIED');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments WHERE invoice_id=$1',[fourth.id])).rows[0].n,1);

 // Seed 499 one-cent historical receipts using the real evidence/balance triggers
 // in a disposable tenant transaction. Each statement updates the canonical
 // balance; a bulk insert would not exercise the per-receipt trigger contract.
 const fifth=(await call('POST','/quotes/'+quotes[4]+'/invoice',owner,{})).invoice;
 const hp='/invoices/'+fifth.id;
 await call('PATCH',hp+'/status',owner,{action:'issue'});
 await db.query('BEGIN');
 try{
  await db.query("SELECT set_config('app.company_id',$1,true)",[A]);
  for(let n=0;n<499;n++)await db.query(
   "INSERT INTO service_invoice_payments(company_id,invoice_id,amount_cents,currency,method,idempotency_key,received_on,payment_reference,evidence_note,recorded_by) VALUES($1,$2,1,'AUD','cash',$3,$4,'fixture cash receipt','Synthetic accepted evidence','a-owner')",
   [A,fifth.id,'bounded-'+n,partial.receivedOn]);
  await db.query('COMMIT');
 }catch(error){await db.query('ROLLBACK');throw error;}
 const h499=await call('GET',hp+'/payments',owner);
 assert.equal(h499.evidence,'recorded');assert.equal(h499.receiptCount,499);assert.equal(h499.paidCents,499);
 const last={...partial,amountCents:1,idempotencyKey:'bounded-last'};
 const accepted=await call('POST',hp+'/payments',owner,last);
 const h500=await call('GET',hp+'/payments',owner);
 assert.equal(h500.evidence,'recorded');assert.equal(h500.receiptCount,500);assert.equal(h500.paidCents,500);
 const boundedAudit=(await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record'")).rows[0].n;
 const refused=await fetch(prefix+hp+'/payments',{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({...last,idempotencyKey:'bounded-next'})});
 assert.equal(refused.status,409);
 const refusal=await refused.json();assert.equal(refusal.code,'PAYMENT_HISTORY_LIMIT');assert.equal(refusal.paymentOutcome,'not_recorded');
 const exact=await call('POST',hp+'/payments',owner,last);
 assert.equal(exact.created,false);assert.equal(exact.paymentId,accepted.paymentId);
 const conflict=await fetch(prefix+hp+'/payments',{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({...last,amountCents:2})});
 assert.equal(conflict.status,409);assert.equal(Object.hasOwn(await conflict.json(),'paymentOutcome'),false);
 assert.equal((await call('GET',hp+'/payments',owner)).paidCents,500);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments WHERE invoice_id=$1',[fifth.id])).rows[0].n,500);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.payment.record'")).rows[0].n,boundedAudit);

 // A lapsed plan stops new invoices but keeps existing invoices and receipts readable.
 await db.query("UPDATE user_subscriptions SET current_period_end=now()-interval '1 minute' WHERE id=$1",[teamSubscription]);
 await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{},402);
 assert.equal((await call('GET',ip+'/payments',owner)).evidence,'recorded');
 assert.equal((await call('GET','/invoices/'+invoice.id,owner)).id,invoice.id);

 // Reads are not audited as mutations.
 const audit=(await db.query("SELECT action,count(*)::int AS n FROM audit_logs GROUP BY action ORDER BY action")).rows;
 assert.equal(audit.some(r=>!r.action.startsWith('business.invoice.')&&!r.action.startsWith('business.payment.')),false,JSON.stringify(audit));
 assert.equal(pool.totalCount,1);
 console.log('INVOICE_RECEIPTS_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
