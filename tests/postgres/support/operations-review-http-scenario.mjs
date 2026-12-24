import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
assert.ok(enabled,'Disposable PostgreSQL required');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-member'),('b-owner')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-member',$1,'member'),('b-owner',$2,'owner')",[A,B]);
 async function seed(co,name){
  const customer=(await db.query("INSERT INTO clients(company_id,name,email,notes) VALUES($1,$2,'private@example.invalid','private note') RETURNING id",[co,name])).rows[0].id;
  const property=(await db.query("INSERT INTO properties(company_id,client_id,address,name) VALUES($1,$2,'Test address','Cleaning property') RETURNING id",[co,customer])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,property_id,title,status,currency,total_cents) VALUES($1,$2,$3,$4,'draft','AUD',100) RETURNING id",[co,customer,property,'Cleaning '+name])).rows[0].id;
  const visit=(await db.query("INSERT INTO visits(company_id,work_order_id,scheduled_start,scheduled_end) VALUES($1,$2,now()-interval '3 hours',now()-interval '2 hours') RETURNING id",[co,job])).rows[0].id;
  const quote=(await db.query("INSERT INTO estimates(company_id,client_id,property_id,currency,subtotal_cents,tax_cents,total_cents,expires_at) VALUES($1,$2,$3,'AUD',100,0,100,now()+interval '1 day') RETURNING id",[co,customer,property])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent',sent_at=now() WHERE company_id=$1 AND id=$2",[co,quote]);
  return {customer,property,job,visit,quote};
 }
 const own=await seed(A,'Alpha %_ Client'),foreign=await seed(B,'Beta Client'),foreignExtra=await seed(B,'Beta Extra');
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-operations-review-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';process.env.OPERATIONS_REVIEW_ENABLED='true';
 const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken,authenticateToken}=await import('../../../server/middleware/auth.ts');
 const {registerOperationsReviewRoutes}=await import('../../../server/routes/core/operations-review-routes.ts');
 const app=express();app.use(express.json());registerOperationsReviewRoutes(app);
 const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
 const {businessCountDefinition,readBusinessCount,BUSINESS_COUNT_TOOLS,UNASSIGNED_VISIT_COUNT_TOOL,PAST_VISIT_COUNT_TOOL,UNBILLED_JOB_COUNT_TOOL,OPEN_JOB_NO_VISIT_COUNT_TOOL,EXPIRED_QUOTE_COUNT_TOOL,EXPIRING_QUOTE_COUNT_TOOL,DRAFT_INVOICE_COUNT_TOOL}=await import('../../../server/intelligence/assistant-business-read.ts');
 const {createToolRegistry}=await import('../../../server/workforce/runtime/tool-registry.ts');
 const {registerAssistantReadRoutes}=await import('../../../server/routes/core/assistant-read-routes.ts');
 const {customerAccess}=await import('../../../server/routes/core/customer-access.ts');
 const {setActiveWorkforceRuntime}=await import('../../../server/workforce/runtime/compose.ts');
 const deny=async()=>{assert.fail('read must never call approval gate');};
 const registry=createToolRegistry({gate:{gateAction:deny,readApproval:deny,claimApproval:deny},audit:{record(){}},redact:v=>v});
 for(const tool of BUSINESS_COUNT_TOOLS)registry.register(businessCountDefinition(tool,(companyId,actorId,capability,signal)=>withTenant(pool,companyId,async client=>{
  if(signal.aborted)throw Error('Assistant read cancelled');
  await client.query('SET LOCAL statement_timeout = 3000');
  return readBusinessCount(client,companyId,actorId,capability);
 })));
 let modelCalls=0;
 const noModel=()=>{modelCalls++;assert.fail('verified operational count must not call a model');};
 setActiveWorkforceRuntime({draftForActor:noModel,draftForTeam:noModel,draftForBusiness:noModel});
 registerAssistantReadRoutes(app,{registry,authenticate:authenticateToken,requireMember:customerAccess(pool)});
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const root='http://127.0.0.1:'+server.address().port+'/api/desk/business/operations-review';
 const owner=generateShortAccessToken('a-owner','admin',A),member=generateShortAccessToken('a-member','admin',A),other=generateShortAccessToken('b-owner','admin',B);
 async function get(path,token,expected=200){const res=await fetch(root+path,{headers:token?{authorization:'Bearer '+token}:{}});const json=await res.json();assert.equal(res.status,expected,path+' '+JSON.stringify(json));assert.equal(res.headers.get('cache-control'),'no-store');return json.data;}
 await get('/exceptions',member,403);await get('/exceptions',null,401);
 const literal=await get('/search?q='+encodeURIComponent('%_')+'&kind=customer',owner);
 assert.deepEqual(literal.rows.map(r=>r.id),[own.customer]);assert.doesNotMatch(JSON.stringify(literal),/private@example|private note/);
 assert.equal((await get('/search?q='+encodeURIComponent('%_')+'&kind=customer',other)).rows.length,0);
 const prop=await get('/search?q=Cleaning&kind=property',owner);assert.equal(prop.rows[0].id,own.property);assert.equal(prop.rows[0].linkId,own.customer);
 assert.equal((await get('/search?q='+foreign.job,owner)).rows.length,0);
 await get('/search?q=x',owner,400);await get('/search?q=Cleaning&companyId='+B,owner,400);
 const summary=await get('/exceptions',owner);assert.equal(summary.buckets.find(b=>b.key==='visit_unassigned').count,1);assert.equal(summary.buckets.find(b=>b.key==='quote_expiring').count,1);assert.equal(summary.buckets.find(b=>b.key==='completed_unbilled').count,0);assert.equal(summary.automaticActionAuthorized,false);
 // Compare the actual restricted PostgreSQL Assistant reader with the mounted exception summary.
 for(const [tool,key] of [[UNASSIGNED_VISIT_COUNT_TOOL,'visit_unassigned'],[PAST_VISIT_COUNT_TOOL,'visit_past_scheduled'],[UNBILLED_JOB_COUNT_TOOL,'completed_unbilled'],[OPEN_JOB_NO_VISIT_COUNT_TOOL,'open_job_no_visit'],[EXPIRED_QUOTE_COUNT_TOOL,'quote_past_expiry'],[EXPIRING_QUOTE_COUNT_TOOL,'quote_expiring'],[DRAFT_INVOICE_COUNT_TOOL,'invoice_draft']]){
  assert.equal(await withTenant(pool,A,c=>readBusinessCount(c,A,'a-owner',tool)),summary.buckets.find(b=>b.key===key).count);
  await assert.rejects(withTenant(pool,A,c=>readBusinessCount(c,A,'a-member',tool)),/denied/);
  await assert.rejects(withTenant(pool,B,c=>readBusinessCount(c,A,'a-owner',tool)),/denied/);
 }
 const assistantURL='http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read';
 const ask=async(text,token,expected)=>{
  const res=await fetch(assistantURL,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify({text})});
  const json=await res.json();assert.equal(res.status,expected,text+' '+JSON.stringify(json));return json.data;
 };
 for(const [text,key,source] of [
  ['Unassigned visit count','visit_unassigned','unassigned_visits'],['Past scheduled visit count','visit_past_scheduled','past_scheduled_visits'],
  ['Completed unbilled job count','completed_unbilled','completed_unbilled_jobs'],['Open job without visit count','open_job_no_visit','open_jobs_no_visit'],
  ['Sent quote past expiry count','quote_past_expiry','sent_quotes_past_expiry'],['Expiring quote count','quote_expiring','expiring_sent_quotes'],['Draft invoice count','invoice_draft','draft_service_invoices']]){
  const answer=await ask(text,owner,200);assert.equal(answer.kind,'answer');assert.equal(answer.source,source);
  assert.equal(answer.count,summary.buckets.find(b=>b.key===key).count);
  await ask(text,member,503);await ask(text,null,401);
 }
 const crossTenant=await ask('Unassigned visit count',other,200);assert.equal(crossTenant.count,2);assert.equal((await ask('Unassigned visit count',owner,200)).count,1);
 await ask('Unassigned visit count',generateShortAccessToken('b-owner','admin',A),403);
 assert.equal(modelCalls,0);setActiveWorkforceRuntime(null);
 const detail=await get('/exceptions/items?bucket=visit_unassigned',owner);assert.equal(detail.rows[0].id,own.visit);assert.equal(detail.rows[0].linkId,own.job);
 const foreignDetail=await get('/exceptions/items?bucket=visit_unassigned',other);assert.deepEqual(new Set(foreignDetail.rows.map(r=>r.id)),new Set([foreign.visit,foreignExtra.visit]));
 const activity=await get('/activity?days=7',owner);assert.equal(activity.rows.filter(r=>r.kind==='job_created').length,1);assert.equal(activity.rows.filter(r=>r.kind==='quote_sent').length,1);assert.ok(activity.rows.every(r=>r.companyId===A));assert.equal(activity.completeAuditHistory,false);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs")).rows[0].n,0);
 console.log('OPERATIONS_REVIEW_HTTP_ACCEPTANCE_OK');
}finally{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await db.end();await scratch.drop();}
