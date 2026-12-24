import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
assert.ok(enabled);
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const U='33333333-3333-4333-8333-333333333333',X='44444444-4444-4444-8444-444444444444',Y='55555555-5555-4555-8555-555555555555';
const scratch=await createScratchDatabase(), db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0044a_audit_company_scope','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES($1),($2),($3),('legacy')",[U,X,Y]);
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ($1,$4,'member'),($2,$4,'member'),($3,$5,'member'),('legacy',$4,'member')",[U,X,Y,A,B]);
 async function seed(co,actor,title){
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[co])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,$3,'draft',100,'AUD') RETURNING id",[co,customer,title])).rows[0].id;
  return (await db.query("INSERT INTO visits(company_id,work_order_id,assigned_user_id,scheduled_start,scheduled_end) VALUES($1,$2,$3,'2027-01-01T00:00:00Z','2027-01-01T01:00:00Z') RETURNING id",[co,job,actor])).rows[0].id;
 }
 const own=await seed(A,U,'Own visit'),other=await seed(A,X,'Other staff'),foreign=await seed(B,Y,'Foreign visit');
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-assigned-visits-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
 const {authenticateToken,generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerAssignedVisitRoutes}=await import('../../../server/routes/core/assigned-visit-routes.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const app=express();app.use(express.json());registerAssignedVisitRoutes(app,{pool,authenticate:authenticateToken});registerBusinessWorkflowRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const base='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const token=(actor,co)=>generateShortAccessToken(actor,'admin',co); // deliberately stale/high JWT role
 async function call(path,auth,expected=200){
  const res=await fetch(base+path,{headers:auth?{authorization:'Bearer '+auth}:{}});
  const body=await res.json();assert.equal(res.status,expected,JSON.stringify(body));
  if(path.startsWith('/my-visits'))assert.equal(res.headers.get('cache-control'),'no-store');
  return body.data;
 }
 const u=token(U,A),x=token(X,A),y=token(Y,B);
 assert.deepEqual((await call('/my-visits',u)).rows.map(r=>r.id),[own]);
 assert.deepEqual((await call('/my-visits',x)).rows.map(r=>r.id),[other]);
 assert.deepEqual((await call('/my-visits',y)).rows.map(r=>r.id),[foreign]);
 assert.deepEqual((await call('/my-visits',token('legacy',A))).rows,[]);
 assert.deepEqual((await call('/my-visits?offset=100',u)).rows,[]);
 await call('/my-visits?staffUserId='+X,u,400);await call('/my-visits?companyId='+B,u,400);
 await call('/my-visits?offset=1',u,400);await call('/my-visits',null,401);
 await call('/my-visits',token(U,B),403);await call('/services',u,403);await call('/jobs',u,403);
 const ownJob=(await db.query("SELECT work_order_id FROM visits WHERE id=$1",[own])).rows[0].work_order_id;
 const otherJob=(await db.query("SELECT work_order_id FROM visits WHERE id=$1",[other])).rows[0].work_order_id;
 const foreignJob=(await db.query("SELECT work_order_id FROM visits WHERE id=$1",[foreign])).rows[0].work_order_id;
 async function change(job,visit,auth,body,expected=200){
  const res=await fetch(base+'/my-visits/'+job+'/'+visit+'/status',{method:'PATCH',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
  const result=await res.json();assert.equal(res.status,expected,JSON.stringify(result));assert.equal(res.headers.get('cache-control'),'no-store');return result.data;
 }
 await change(ownJob,own,u,{status:'arrived'},409);
 await change(otherJob,other,u,{status:'arrived'},404);
 await change(foreignJob,foreign,u,{status:'arrived'},404);
 await change(ownJob,own,u,{status:'cancelled'},400);
 await change(ownJob,own,u,{status:'arrived',assignedUserId:X},400);
 await db.query("UPDATE work_orders SET status='scheduled' WHERE id=$1",[ownJob]);
 // A failed audit insert must roll back the canonical visit transition.
 await db.query(`CREATE FUNCTION fail_assigned_audit() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION 'test audit failure'; END; $fixture$; CREATE TRIGGER fail_assigned_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_assigned_audit();`);
 await change(ownJob,own,u,{status:'arrived'},500);
 assert.equal((await db.query("SELECT status FROM visits WHERE id=$1",[own])).rows[0].status,'scheduled');
 await db.query('DROP TRIGGER fail_assigned_audit ON audit_logs; DROP FUNCTION fail_assigned_audit();');
 // Reassignment immediately denies stale staff before any change.
 await db.query("UPDATE visits SET assigned_user_id=$1 WHERE id=$2",[X,own]);
 await change(ownJob,own,u,{status:'arrived'},404);
 await db.query("UPDATE visits SET assigned_user_id=$1 WHERE id=$2",[U,own]);
 const [arrived,replayed]=await Promise.all([change(ownJob,own,u,{status:'arrived'}),change(ownJob,own,u,{status:'arrived'})]);
 assert.ok(arrived.arrivedAt);assert.equal(arrived.arrivedAt,replayed.arrivedAt);
 await change(ownJob,own,u,{status:'in_progress'});
 await change(ownJob,own,u,{status:'completed',completionNote:'Done'},409);
 await db.query("UPDATE work_orders SET status='in_progress' WHERE id=$1",[ownJob]);
 await change(ownJob,own,u,{status:'completed'},400);
 const completed=await change(ownJob,own,u,{status:'completed',completionNote:'Done'});
 assert.ok(completed.completedAt);
 assert.equal((await change(ownJob,own,u,{status:'completed',completionNote:'Done'})).completedAt,completed.completedAt);
 await change(ownJob,own,u,{status:'completed',completionNote:'Different'},409);
 assert.equal((await db.query("SELECT tech_notes FROM visits WHERE id=$1",[own])).rows[0].tech_notes,'Done');
 assert.equal((await db.query("SELECT status FROM work_orders WHERE id=$1",[ownJob])).rows[0].status,'in_progress');
 await db.query("UPDATE users SET is_active=false WHERE id=$1",[X]);await call('/my-visits',x,403);
 await change(otherJob,other,x,{status:'arrived'},403);
 await db.query("DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",[U,A]);await call('/my-visits',u,403);
 await change(ownJob,own,u,{status:'completed',completionNote:'Done'},403);
 const receipts=(await db.query('SELECT company_id,user_id,resource_id,metadata FROM audit_logs ORDER BY metadata->>\'status\'')).rows;
 assert.equal(receipts.length,3);assert.ok(receipts.every(r=>r.company_id===A&&r.user_id===U&&r.resource_id===own));
 assert.deepEqual(receipts.map(r=>r.metadata.status),['arrived','completed','in_progress']);
 console.log('ASSIGNED_VISITS_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>server.close(resolve));
 if(pool)await pool.end();if(authPool&&authPool!==pool)await authPool.end();
 await db.end();await scratch.drop();
}
