// #196: committed-transition contract against the actual mounted business routes and schema.
// A consumer re-reads canonical rows under its own tenant scope and derives typed transitions
// only from committed state. Runs only against disposable PostgreSQL.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {seedPaidPlan} from './paid-plan-fixture.mjs';

assert.ok(enabled,'Disposable PostgreSQL opt-in required');
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const U='33333333-3333-4333-8333-333333333333';
const scratch=await createScratchDatabase(), db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();
 await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
 action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0056_chatbot_booking_staff_hours','0063_staff_hours_generation','0086_booking_calendar_settings','0088_booking_series'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id,name) VALUES('a-owner',''),('b-owner',''),($1,'Alpha Cleaner')",[U]);
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ('a-owner',$1,'owner'),('b-owner',$2,'owner'),($3,$1,'member')",[A,B,U]);
 // Quotes and invoices are paid features; both test companies hold a current paid plan.
 await seedPaidPlan(db,A,'a-owner');await seedPaidPlan(db,B,'b-owner');
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer A') RETURNING id",[A])).rows[0].id;
 const property=(await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'1 Test Street') RETURNING id",[A,customer])).rows[0].id;

 process.env.DATABASE_URL=scratch.url;
 delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-committed-transition-secret';process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');
 pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
 const {deriveCommittedTransitions:derive,checkTransitionFresh,transitionEffectKey}=await import('../../../server/modules/business/committed-transition.mjs');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const prefix='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const owner=generateShortAccessToken('a-owner','admin',A),other=generateShortAccessToken('b-owner','admin',B);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(prefix+path,{method,headers:{authorization:'Bearer '+auth,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return expected===200?result.data:result;
 }
 // Consumer re-read: restricted role, tenant pinned, reference columns only.
 const sources={
  quote:'SELECT id,company_id::text AS "companyId",status FROM estimates WHERE id=$1',
  job:'SELECT id,company_id::text AS "companyId",status FROM work_orders WHERE id=$1',
  visit:'SELECT id,company_id::text AS "companyId",status FROM visits WHERE id=$1',
  invoice:'SELECT id,company_id::text AS "companyId",status,paid_cents AS "paidCents",total_cents AS "totalCents" FROM service_invoices WHERE id=$1',
 };
 const read=(kind,id,co=A)=>withTenant(pool,co,async client=>(await client.query(sources[kind],[id])).rows[0]??null);
 const receipts=async()=>(await db.query('SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1',[A])).rows[0].n;
 // Run one mounted mutation and return the transitions a consumer derives from committed rows.
 async function observe(kind,id,mutate){
  const before=id?await read(kind,id):null;
  const result=await mutate();
  const recordId=id??result;
  return {result,transitions:derive({companyId:A,recordKind:kind,before,after:await read(kind,recordId)})};
 }
 const kinds=list=>list.map(t=>t.kind);

 const s=await call('POST','/services',owner,{name:'Cleaning',pricingMode:'hourly',rateCents:10000,currency:'AUD',durationMinutes:90});
 const created=await call('POST','/quotes',owner,{clientId:customer,propertyId:property,serviceId:s.id,durationMinutes:90,taxRateBps:1000,creationKey:'contract'});
 const q=created.quote.id,qp='/quotes/'+q;
 assert.deepEqual(kinds(derive({companyId:A,recordKind:'quote',after:await read('quote',q)})),['quote.created']);
 assert.deepEqual(kinds((await observe('quote',q,()=>call('PATCH',qp+'/status',owner,{status:'sent'}))).transitions),['quote.sent']);
 // Exact replay is a committed no-op: no receipt and no transition.
 let n=await receipts();
 assert.deepEqual((await observe('quote',q,()=>call('PATCH',qp+'/status',owner,{status:'sent'}))).transitions,[]);
 assert.equal(await receipts(),n);
 // Another company cannot move the quote; nothing committed means nothing to deliver.
 assert.deepEqual((await observe('quote',q,()=>call('PATCH',qp+'/status',other,{status:'approved'},404))).transitions,[]);
 const [approved]=(await observe('quote',q,()=>call('PATCH',qp+'/status',owner,{status:'approved'}))).transitions;
 assert.equal(approved.kind,'quote.approved');assert.equal(approved.companyId,A);
 assert.equal(checkTransitionFresh(approved,await read('quote',q)),'current');
 // Two-company denial: the other tenant's consumer cannot even see the row.
 assert.equal(await read('quote',q,B),null);
 assert.equal(checkTransitionFresh(approved,await read('quote',q,B)),'missing');
 assert.throws(()=>derive({companyId:B,recordKind:'quote',after:{...approved,id:q,companyId:A,status:'approved'}}),/Invalid committed transition/);

 const job=(await call('POST',qp+'/job',owner,{title:'Clean'})).id,jp='/jobs/'+job;
 const v=(await call('POST',jp+'/visits',owner,{start:'2027-01-05T00:00:00Z',end:'2027-01-05T01:30:00Z'})).id,vp=jp+'/visits/'+v;
 await call('PATCH',vp+'/assignment',owner,{userId:U});
 assert.deepEqual(kinds((await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'scheduled'}))).transitions),['job.scheduled']);
 assert.deepEqual(kinds((await observe('visit',v,()=>call('PATCH',vp+'/status',owner,{status:'arrived'}))).transitions),['visit.arrived']);
 assert.deepEqual(kinds((await observe('visit',v,()=>call('PATCH',vp+'/status',owner,{status:'in_progress'}))).transitions),['visit.started']);
 // A failed durable receipt rolls back the job write, so no transition is visible to any consumer.
 await db.query(`CREATE FUNCTION reject_job_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.action='business.job.transition' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER reject_job_receipt BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_job_receipt();`);
 assert.deepEqual((await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'in_progress'},500))).transitions,[]);
 assert.equal((await read('job',job)).status,'scheduled');
 await db.query('DROP TRIGGER reject_job_receipt ON audit_logs; DROP FUNCTION reject_job_receipt();');
 assert.deepEqual(kinds((await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'in_progress'}))).transitions),['job.started']);
 // A refused lifecycle step (unfinished visit) commits nothing.
 assert.deepEqual((await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'completed'},409))).transitions,[]);
 assert.deepEqual(kinds((await observe('visit',v,()=>call('PATCH',vp+'/status',owner,{status:'completed',completionNote:'Service completed'}))).transitions),['visit.completed']);
 const [done]=(await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'completed'}))).transitions;
 assert.equal(done.kind,'job.completed');
 assert.deepEqual((await observe('job',job,()=>call('PATCH',jp+'/status',owner,{status:'completed'}))).transitions,[],'completion replay');
 // The same completion seen again (a retry or a second template) names the same effect.
 const again=derive({companyId:A,recordKind:'job',before:{id:job,companyId:A,status:'in_progress'},after:await read('job',job)})[0];
 assert.equal(transitionEffectKey(again,'job_completion.invoice_review'),transitionEffectKey(done,'job_completion.invoice_review'));

 const draft=await observe('invoice',null,async()=>(await call('POST',qp+'/invoice',owner,{})).invoice.id);
 const inv=draft.result,ip='/invoices/'+inv;
 assert.deepEqual(kinds(draft.transitions),['invoice.created']);
 assert.deepEqual(kinds((await observe('invoice',inv,()=>call('PATCH',ip+'/status',owner,{action:'issue'}))).transitions),['invoice.issued']);
 // A partial payment, even sent twice at once, is one recorded payment and not a paid invoice.
 const payment={amountCents:6000,currency:'AUD',method:'payid',idempotencyKey:'receipt-1',receivedOn:'2026-12-18',reference:'bank-entry-1',evidenceNote:'Matched cleared funds',confirmedReceived:true};
 const part=await observe('invoice',inv,()=>Promise.all([call('POST',ip+'/payments',owner,payment),call('POST',ip+'/payments',owner,payment)]));
 assert.deepEqual(kinds(part.transitions),['invoice.payment_recorded']);
 assert.equal(part.transitions[0].occurrence,'invoice.payment_recorded@paid:6000');
 assert.deepEqual((await observe('invoice',inv,()=>call('POST',ip+'/payments',owner,payment))).transitions,[],'payment replay');
 const full=await observe('invoice',inv,()=>call('POST',ip+'/payments',owner,{...payment,amountCents:10500,idempotencyKey:'receipt-2'}));
 assert.deepEqual(kinds(full.transitions),['invoice.payment_recorded','invoice.paid']);
 assert.equal(checkTransitionFresh(full.transitions[1],await read('invoice',inv)),'current');
 assert.equal(checkTransitionFresh(full.transitions[1],await read('invoice',inv,B)),'missing');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1',[B])).rows[0].n,0);
 console.log('COMMITTED_TRANSITION_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
