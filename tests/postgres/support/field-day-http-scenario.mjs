import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
assert.ok(enabled,'Disposable PostgreSQL required');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',U='33333333-3333-4333-8333-333333333333',X='44444444-4444-4444-8444-444444444444',Y='55555555-5555-4555-8555-555555555555';
const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0044a_audit_company_scope','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES($1),($2),($3)",[U,X,Y]);
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ($1,$4,'member'),($2,$4,'member'),($3,$5,'member')",[U,X,Y,A,B]);
 async function seed(co,actor,title,start,end){
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[co])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,$3,'scheduled',100,'AUD') RETURNING id",[co,customer,title])).rows[0].id;
  return (await db.query("INSERT INTO visits(company_id,work_order_id,assigned_user_id,scheduled_start,scheduled_end) VALUES($1,$2,$3,$4,$5) RETURNING id",[co,job,actor,start,end])).rows[0].id;
 }
 // Melbourne spring-forward 2026-10-04: UTC bounds 14:00 prior day to 13:00 current day.
 const first=await seed(A,U,'Own first','2026-10-03T13:30:00Z','2026-10-03T14:30:00Z');
 const second=await seed(A,U,'Own second','2026-10-03T15:00:00Z','2026-10-03T16:00:00Z');
 await seed(A,U,'Following day','2026-10-04T13:00:00Z','2026-10-04T14:00:00Z');
 const coworker=await seed(A,X,'Other staff','2026-10-03T15:00:00Z','2026-10-03T16:00:00Z');
 const foreign=await seed(B,Y,'Other company','2026-10-03T15:00:00Z','2026-10-03T16:00:00Z');
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-field-day-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';process.env.FIELD_DAY_ENABLED='true';
 const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
 const {authenticateToken,generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerAssignedVisitRoutes}=await import('../../../server/routes/core/assigned-visit-routes.ts');
 const app=express();app.use(express.json());registerAssignedVisitRoutes(app,{pool,authenticate:authenticateToken});
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const root='http://127.0.0.1:'+server.address().port+'/api/desk/business/my-day?';
 const token=(actor,co)=>generateShortAccessToken(actor,'admin',co);
 async function read(auth,query='date=2026-10-04&timezone=Australia%2FMelbourne',expected=200){
  const res=await fetch(root+query,{headers:auth?{authorization:'Bearer '+auth}:{}});
  const body=await res.json();assert.equal(res.status,expected,JSON.stringify(body));assert.equal(res.headers.get('cache-control'),'no-store');return body.data;
 }
 const u=token(U,A),x=token(X,A),y=token(Y,B);
 const own=await read(u);assert.deepEqual(own.visits.map(v=>v.id),[first,second]);assert.equal(own.window.minutes,1380);assert.equal(own.schedule.coveredMinutes,90);assert.equal(own.schedule.gaps[0].minutes,30);assert.equal(own.review.closureAuthorized,false);
 assert.deepEqual((await read(x)).visits.map(v=>v.id),[coworker]);assert.deepEqual((await read(y)).visits.map(v=>v.id),[foreign]);
 assert.equal((await read(u,'date=2026-04-05&timezone=Australia%2FMelbourne')).window.minutes,1500);
 await read(null,undefined,401);await read(token(U,B),undefined,403);await read(u,'date=2026-02-30&timezone=UTC',400);await read(u,'date=2026-10-04&timezone=bad%2Fzone',400);await read(u,'date=2026-10-04&timezone=UTC&actorId='+X,400);
 await db.query("DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",[U,A]);await read(u,undefined,403);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs")).rows[0].n,0);
 console.log('FIELD_DAY_HTTP_ACCEPTANCE_OK');
}finally{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await db.end();await scratch.drop();}
