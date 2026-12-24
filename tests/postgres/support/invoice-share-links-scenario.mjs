// Mounted customer invoice link acceptance (#1115, #684); disposable PostgreSQL only.
// Production business and public routes over HTTP with real JWTs, RLS, triggers and audit.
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
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha Cleaning'),($2,'Beta')",[A,B]);
 // Production parity with 0041a: desk_app reads only its own company row.
 await db.query(`ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
  CREATE POLICY companies_tenant_boundary ON public.companies FOR SELECT TO desk_app USING (id=NULLIF(current_setting('app.company_id',true),'')::uuid);
  GRANT SELECT ON public.companies TO desk_app;`);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-member')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-member',$1,'member')",[A,B]);
 // Quotes and invoices are paid features; both test companies hold a current paid plan.
 await seedPaidPlan(db,A,'a-owner');await seedPaidPlan(db,B,'b-owner');
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Private Customer Name') RETURNING id",[A])).rows[0].id;
 const quotes=[];
 for(let n=0;n<2;n++){
  const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Completed job','draft',16500,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const q=(await db.query("INSERT INTO estimates(company_id,client_id,currency,subtotal_cents,tax_cents,total_cents) VALUES($1,$2,'AUD',15000,1500,16500) RETURNING id",[A,customer])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[q,j]);
  await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
  quotes.push(q);
 }
 for(const m of ['0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots','0078_service_payment_methods','0092_service_invoice_share_links'])await db.query(readMigration(m));
 // Reapplying 0092 changes nothing.
 await db.query(readMigration('0092_service_invoice_share_links'));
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
 const {registerPublicInvoiceRoutes}=await import('../../../server/routes/core/public-invoice-routes.ts');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);registerPublicInvoiceRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const base='http://127.0.0.1:'+server.address().port;
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),other=token('b-owner',B),member=token('a-member',A);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(base+'/api/desk/business'+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return result.data;
 }
 async function view(company,secret,expected=200,suffix=''){
  const response=await fetch(base+'/api/public/invoice-view/'+company+'/'+secret+suffix);
  const result=await response.json();
  assert.equal(response.status,expected,'public view '+JSON.stringify(result));
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  return result.data;
 }

 const settings={enabled:true,currency:'AUD',recipientName:'Alpha Cleaning Pty Ltd',paymentTerms:'Use the invoice reference.',confirmedRecipient:true};
 await call('PUT','/payment-methods/payid',owner,{...settings,payidValue:'accounts@example.test',bankBsb:'',bankAccountNumber:''});
 await call('PUT','/payment-methods/bank_transfer',owner,{...settings,payidValue:'',bankBsb:'123-456',bankAccountNumber:'12345678'});

 // A draft cannot be shared.
 const invoice=(await call('POST','/quotes/'+quotes[0]+'/invoice',owner,{})).invoice, ip='/invoices/'+invoice.id;
 assert.deepEqual(await call('GET',ip+'/share-link',owner),{invoiceId:invoice.id,link:null});
 await call('POST',ip+'/share-link',owner,{},409);
 await call('PATCH',ip+'/status',owner,{action:'issue'});

 // Boundaries for the owner routes.
 await call('POST',ip+'/share-link',member,{},403);
 await call('POST',ip+'/share-link',other,{},404);
 await call('POST',ip+'/share-link',null,{},401);
 await call('POST',ip+'/share-link',owner,{companyId:B},400);

 // Make a link; the secret is returned once and never readable again.
 const first=await call('POST',ip+'/share-link',owner,{});
 assert.match(first.token,/^[A-Za-z0-9_-]{43}$/);assert.equal(first.invoiceId,invoice.id);assert.equal(first.replacedLinks,0);
 const status=await call('GET',ip+'/share-link',owner);
 assert.equal(status.link.id,first.id);assert.equal(status.link.expired,false);
 assert.equal(JSON.stringify(status).includes(first.token),false);
 const stored=(await db.query('SELECT token_hash,created_by FROM service_invoice_share_links WHERE id=$1',[first.id])).rows[0];
 assert.equal(Math.round((Date.parse(first.expiresAt)-Date.parse(first.createdAt))/86400000),30,'links last 30 days');
 assert.match(stored.token_hash,/^[0-9a-f]{64}$/);assert.notEqual(stored.token_hash,first.token);assert.equal(stored.created_by,'a-owner');

 // The customer sees amounts and issue-time instructions, nothing private.
 const shown=await view(A,first.token);
 assert.equal(shown.businessName,'Alpha Cleaning');assert.equal(shown.reference,invoice.id);assert.equal(shown.status,'sent');
 assert.equal(shown.balanceCents,16500);
 assert.deepEqual(shown.payment.methods.map(m=>m.method).sort(),['bank_transfer','payid']);
 for(const hidden of ['Private Customer Name',customer,invoice.quoteId,invoice.workOrderId,'a-owner',first.token])assert.equal(JSON.stringify(shown).includes(hidden),false,hidden);

 // A recorded payment shows on the next view.
 await call('POST',ip+'/payments',owner,{amountCents:6000,currency:'AUD',method:'payid',idempotencyKey:'share-partial',receivedOn:'2026-12-22',reference:'bank-1',evidenceNote:'Matched cleared funds',confirmedReceived:true});
 const partial=await view(A,first.token);
 assert.equal(partial.status,'partial');assert.equal(partial.paidCents,6000);assert.equal(partial.balanceCents,10500);

 // Every refused link answers the same 404.
 const tampered=first.token.slice(0,-1)+(first.token.endsWith('A')?'B':'A');
 for(const [company,secret,suffix] of [[A,tampered,''],[B,first.token,''],[A,'short',''],['not-a-company',first.token,''],[A,first.token,'?companyId='+B]])
  await view(company,secret,404,suffix);

 // A new link replaces the old one; revoking turns it off; a second revoke changes nothing.
 const second=await call('POST',ip+'/share-link',owner,{});
 assert.equal(second.replacedLinks,1);
 await view(A,first.token,404);
 await view(A,second.token);
 const revoked=await call('POST',ip+'/share-link/revoke',owner,{});
 assert.equal(revoked.revoked,true);assert.equal(revoked.id,second.id);
 await view(A,second.token,404);
 assert.equal((await call('POST',ip+'/share-link/revoke',owner,{})).revoked,false);
 assert.deepEqual(await call('GET',ip+'/share-link',owner),{invoiceId:invoice.id,link:null});

 // An expired link stops working. Only the disposable superuser can backdate a row.
 const third=await call('POST',ip+'/share-link',owner,{});
 await db.query('ALTER TABLE service_invoice_share_links DISABLE TRIGGER service_invoice_share_link_guard');
 await db.query("UPDATE service_invoice_share_links SET created_at=now()-interval '3 days',expires_at=now()-interval '1 day' WHERE id=$1",[third.id]);
 await db.query('ALTER TABLE service_invoice_share_links ENABLE TRIGGER service_invoice_share_link_guard');
 await view(A,third.token,404);
 assert.equal((await call('GET',ip+'/share-link',owner)).link.expired,true);

 // A void invoice shows nothing to pay and no instructions.
 const voidInvoice=(await call('POST','/quotes/'+quotes[1]+'/invoice',owner,{})).invoice;
 await call('PATCH','/invoices/'+voidInvoice.id+'/status',owner,{action:'issue'});
 const voidLink=await call('POST','/invoices/'+voidInvoice.id+'/share-link',owner,{});
 await call('PATCH','/invoices/'+voidInvoice.id+'/status',owner,{action:'void'});
 const voided=await view(A,voidLink.token);
 assert.equal(voided.status,'void');assert.equal(voided.balanceCents,0);assert.deepEqual(voided.payment.methods,[]);

 // The database refuses a link longer than 30 days.
 await assert.rejects(db.query("INSERT INTO service_invoice_share_links(company_id,invoice_id,token_hash,created_by,expires_at) VALUES($1,$2,repeat('a',64),'a-owner',now()+interval '31 days')",[A,voidInvoice.id]),/check constraint/);
 // Links are append-only apart from one revocation, and tenant RLS hides other companies' links.
 await assert.rejects(db.query('DELETE FROM service_invoice_share_links WHERE id=$1',[first.id]),/append-only/);
 await assert.rejects(db.query("UPDATE service_invoice_share_links SET token_hash=repeat('0',64) WHERE id=$1",[voidLink.id]),/only be revoked once/);
 await assert.rejects(db.query("UPDATE service_invoice_share_links SET revoked_at=NULL,revoked_by=NULL WHERE id=$1",[first.id]),/only be revoked once/);
 await db.query('BEGIN');
 await db.query('SET LOCAL ROLE desk_app');
 await db.query("SELECT set_config('app.company_id',$1,true)",[B]);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_share_links')).rows[0].n,0);
 await assert.rejects(db.query('DELETE FROM service_invoice_share_links'),/permission denied/);
 await db.query('ROLLBACK');

 // Audit: one receipt per link made and per real revocation.
 const audit=Object.fromEntries((await db.query("SELECT action,count(*)::int AS n FROM audit_logs WHERE action LIKE 'business.invoice.share%' GROUP BY action")).rows.map(r=>[r.action,r.n]));
 assert.deepEqual(audit,{'business.invoice.share':4,'business.invoice.share_revoke':1});

 // Rollback refuses while links exist.
 await assert.rejects(db.query(readMigration('0092_service_invoice_share_links','down')),/0092 down refused/);
 console.log('INVOICE_SHARE_LINKS_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
