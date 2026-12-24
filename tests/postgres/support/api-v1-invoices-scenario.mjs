// Internal API v1 invoices and payments (#1407 item 5, #684); disposable PostgreSQL only.
// Real JWTs, roles, two-business isolation, Idempotency-Key replay, cursor lists, triggers and audit.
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
 process.env.DATABASE_URL=scratch.url;
 delete process.env.AUTH_DATABASE_URL;
 delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';
 process.env.JWT_SECRET='disposable-business-http-test-secret';
 process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');
 pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const {registerApiV1}=await import('../../../server/api/v1/index.ts');
 const {createV1RateLimit}=await import('../../../server/api/v1/rate-limit.ts');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);registerApiV1(app,{rateLimit:createV1RateLimit({perMinute:1000})});
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});

 const base='http://127.0.0.1:'+server.address().port;
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),admin=token('a-admin',A),other=token('b-owner',B),member=token('a-member',A);
 const call=async(method,path,auth,body,headers={})=>{
  const res=await fetch(base+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:res.status,body:await res.json().catch(()=>null)};
 };
 const key=()=>crypto.randomUUID();
 const receipt=(amountCents,extra={})=>({amountCents,currency:'AUD',method:'bank_transfer',receivedOn:'2026-12-22',reference:'bank-'+amountCents,evidenceNote:'Matched cleared funds',confirmedReceived:true,...extra});

 // The invoice is made through the desk route (creating invoices in v1 comes with the paid-plan kernel check).
 const made=await call('POST','/api/desk/business/quotes/'+quotes[0]+'/invoice',owner,{});
 assert.equal(made.status,200,JSON.stringify(made.body));
 const invoice=made.body.data.invoice, iv='/api/v1/invoices/'+invoice.id;

 // Sign-in, role and business boundaries.
 assert.equal((await call('GET','/api/v1/invoices')).status,401);
 assert.equal((await call('GET','/api/v1/invoices',member)).status,403);
 assert.equal((await call('GET',iv,other)).status,404);
 assert.deepEqual((await call('GET','/api/v1/invoices',other)).body,{data:[],nextCursor:null});
 assert.equal((await call('GET','/api/v1/invoices?status=bogus',owner)).body.code,'INVALID_REQUEST');

 // List and read.
 const list=await call('GET','/api/v1/invoices',owner);
 assert.equal(list.status,200);assert.equal(list.body.data.length,1);assert.equal(list.body.data[0].id,invoice.id);assert.equal(list.body.nextCursor,null);
 assert.equal((await call('GET','/api/v1/invoices?status=draft',owner)).body.data.length,1);
 assert.equal((await call('GET','/api/v1/invoices?status=paid',owner)).body.data.length,0);
 assert.equal((await call('GET',iv,owner)).body.data.status,'draft');

 // Issue through v1; issuing again is refused and writes no audit.
 const issued=await call('PATCH',iv+'/status',admin,{action:'issue'});
 assert.equal(issued.status,200,JSON.stringify(issued.body));assert.equal(issued.body.data.status,'sent');
 assert.equal((await call('PATCH',iv+'/status',admin,{action:'issue'})).status,409);
 assert.equal((await call('PATCH',iv+'/status',owner,{action:'refund'})).body.code,'INVALID_REQUEST');
 assert.equal((await call('GET',iv+'/payment-instructions',owner)).body.data.evidence,'not_configured');

 // Receipts: the Idempotency-Key is the receipt key; an exact retry returns the first receipt once.
 assert.equal((await call('POST',iv+'/payments',admin,receipt(6000))).body.code,'IDEMPOTENCY_KEY_REQUIRED');
 const k1=key();
 const first=await call('POST',iv+'/payments',admin,receipt(6000),{'Idempotency-Key':k1});
 assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.data.invoice.paidCents,6000);assert.equal(first.body.data.invoice.status,'partial');
 const again=await call('POST',iv+'/payments',admin,receipt(6000),{'Idempotency-Key':k1});
 assert.equal(again.status,200);assert.equal(again.body.data.created,false);assert.equal(again.body.data.paymentId,first.body.data.paymentId);
 assert.equal((await call('POST',iv+'/payments',admin,receipt(6100),{'Idempotency-Key':k1})).body.code,'IDEMPOTENCY_KEY_REUSED');
 assert.equal((await call('POST',iv+'/payments',admin,receipt(20000),{'Idempotency-Key':key()})).body.code,'PAYMENT_EXCEEDS_BALANCE');
 assert.equal((await call('POST',iv+'/payments',other,receipt(100),{'Idempotency-Key':key()})).status,404);
 const second=await call('POST',iv+'/payments',owner,receipt(10500),{'Idempotency-Key':key()});
 assert.equal(second.body.data.invoice.status,'paid');

 // Reversal: owner only, with its own Idempotency-Key; nothing is deleted and the balance comes back.
 const rv=iv+'/payments/'+second.body.data.paymentId+'/reversal';
 assert.equal((await call('POST',rv,admin,{reason:'Bounced',confirmedReversal:true},{'Idempotency-Key':key()})).status,403);
 assert.equal((await call('POST',rv,owner,{reason:'Bounced'},{'Idempotency-Key':key()})).body.code,'INVALID_REQUEST');
 const rk=key();
 const reversed=await call('POST',rv,owner,{reason:'Transfer bounced',confirmedReversal:true},{'Idempotency-Key':rk});
 assert.equal(reversed.status,200,JSON.stringify(reversed.body));assert.equal(reversed.body.data.created,true);assert.equal(reversed.body.data.invoice.paidCents,6000);
 const replayed=await call('POST',rv,owner,{reason:'Transfer bounced',confirmedReversal:true},{'Idempotency-Key':rk});
 assert.equal(replayed.body.data.created,false);assert.equal(replayed.body.data.reversalId,reversed.body.data.reversalId);
 assert.equal((await call('POST',rv,owner,{reason:'Again',confirmedReversal:true},{'Idempotency-Key':key()})).body.code,'RECEIPT_ALREADY_REVERSED');
 assert.equal((await call('POST',rv,owner,{reason:'Changed reason',confirmedReversal:true},{'Idempotency-Key':rk})).body.code,'IDEMPOTENCY_KEY_REUSED');

 const history=await call('GET',iv+'/payments',owner);
 assert.equal(history.body.data.evidence,'recorded');assert.equal(history.body.data.paidCents,6000);assert.equal(history.body.data.receiptCount,2);
 assert.equal(history.body.data.receipts.find(r=>r.id===second.body.data.paymentId).reversal.reason,'Transfer bounced');
 assert.equal(JSON.stringify(history.body).includes(k1),false,'no idempotency key is returned');

 // Company-wide receipts: newest first, reversed marked, cursor paging, no keys, no other business.
 const all=await call('GET','/api/v1/payments',owner);
 assert.equal(all.status,200);assert.deepEqual(all.body.data.map(r=>[r.amountCents,r.reversed]),[[10500,true],[6000,false]]);
 assert.equal(JSON.stringify(all.body).includes(k1),false);
 const page1=await call('GET','/api/v1/payments?limit=1',owner);
 assert.equal(page1.body.data.length,1);assert.ok(page1.body.nextCursor);
 const page2=await call('GET','/api/v1/payments?limit=1&cursor='+page1.body.nextCursor,owner);
 assert.equal(page2.body.data[0].amountCents,6000);
 assert.equal((await call('GET','/api/v1/payments?cursor=bad',owner)).body.code,'INVALID_CURSOR');
 assert.deepEqual((await call('GET','/api/v1/payments',other)).body,{data:[],nextCursor:null});
 assert.equal((await call('GET','/api/v1/payments',member)).status,403);

 // The OpenAPI document lists the new routes for signed-in callers.
 const doc=await call('GET','/api/v1/openapi.json',owner);
 for(const p of ['/api/v1/invoices','/api/v1/invoices/{invoiceId}/payments/{paymentId}/reversal','/api/v1/payments'])assert.ok(doc.body.paths[p],p);

 // Audit: one receipt per real write, none for replays or no-ops.
 const audit=Object.fromEntries((await db.query("SELECT action,count(*)::int AS n FROM audit_logs WHERE company_id=$1 GROUP BY action",[A])).rows.map(r=>[r.action,r.n]));
 assert.equal(audit['business.invoice.transition'],1);assert.equal(audit['business.payment.record'],2);assert.equal(audit['business.payment.reverse'],1);
 console.log('API_V1_INVOICES_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
