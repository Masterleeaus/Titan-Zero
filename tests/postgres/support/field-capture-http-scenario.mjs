import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','candidates/DRAFT_field_capture'])await db.query(readMigration(m));
 await db.query(readMigration('candidates/DRAFT_field_capture'));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-member'),('b-owner')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-member',$1,'member'),('b-owner',$2,'owner')",[A,B]);
 async function seed(co){const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[co])).rows[0].id;const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title) VALUES($1,$2,'Cleaning') RETURNING id",[co,customer])).rows[0].id;const visit=(await db.query("INSERT INTO visits(company_id,work_order_id,scheduled_start,scheduled_end) VALUES($1,$2,'2027-01-01T00:00:00Z','2027-01-01T01:00:00Z') RETURNING id",[co,job])).rows[0].id;return {job,visit};}
 const own=await seed(A),second=await seed(A),foreign=await seed(B);
 const deletedVisit=(await db.query("INSERT INTO visits(company_id,work_order_id,scheduled_start,scheduled_end) VALUES($1,$2,'2027-01-02T00:00:00Z','2027-01-02T01:00:00Z') RETURNING id",[A,own.job])).rows[0].id;
 await db.query('DELETE FROM visits WHERE company_id=$1 AND id=$2',[A,deletedVisit]);
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-field-capture-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';process.env.FIELD_CAPTURE_ENABLED='true';
 const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerFieldCaptureRoutes}=await import('../../../server/routes/core/field-capture-routes.ts');
 const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
 const app=express();app.use(express.json());registerFieldCaptureRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const root='http://127.0.0.1:'+server.address().port+'/api/desk/business/field-capture/jobs/';
 const owner=generateShortAccessToken('a-owner','admin',A),member=generateShortAccessToken('a-member','admin',A),other=generateShortAccessToken('b-owner','admin',B);
 async function call(method,path,token,body,expected=200){const res=await fetch(root+path,{method,headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const json=await res.json();assert.equal(res.status,expected,method+' '+path+' '+JSON.stringify(json));assert.equal(res.headers.get('cache-control'),'no-store');return expected===200?json.data:json;}
 await call('GET',own.job,member,undefined,403);await call('GET',own.job,other,undefined,404);await call('GET',foreign.job,owner,undefined,404);
 const note={id:randomUUID(),source:'manual_note',originalText:'  I promised to confirm the date.  ',visitId:own.visit,consentConfirmed:true};
 assert.deepEqual(await call('POST',own.job,owner,{...note,consentConfirmed:false},400),{error:'Invalid capture request'});
 for(const visitId of [randomUUID(),deletedVisit,second.visit,foreign.visit]){
  assert.deepEqual(await call('POST',own.job,owner,{...note,visitId},422),{error:'Invalid capture visit'});
 }
 assert.equal((await db.query('SELECT count(*)::int AS n FROM public.field_capture_notes WHERE id=$1',[note.id])).rows[0].n,0);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE 'business.field_capture.%'")).rows[0].n,0);
 const first=await call('POST',own.job,owner,note);assert.equal(first.originalText,note.originalText);await call('POST',own.job,owner,note);
 assert.deepEqual(await call('POST',own.job,owner,{...note,originalText:'Changed'},409),{error:'Capture changed or conflicts. Reload and review.'});
 assert.deepEqual(await call('POST',own.job,owner,{...note,visitId:second.visit},409),{error:'Capture changed or conflicts. Reload and review.'});
 assert.equal((await call('GET',own.job+'?mode=review',owner)).rows.length,1);
 const path=own.job+'/'+note.id,review={id:randomUUID(),expectedVersion:0,action:'confirm',title:'Confirm date',dueAt:'2026-01-01T00:00:00Z',reason:'Reviewed original'};
 await call('POST',path+'/review',owner,review);await call('POST',path+'/review',owner,review);
 await call('POST',path+'/review',owner,{...review,id:randomUUID()},409);
 const open=await call('GET',own.job+'?mode=commitments',owner);assert.equal(open.rows.length,1);assert.equal(open.rows[0].status.automaticActionAuthorized,false);
 assert.equal((await call('GET',own.job+'?mode=review',owner)).rows.length,0);
 const resolved=await call('POST',path+'/review',owner,{id:randomUUID(),expectedVersion:1,action:'resolve',title:null,dueAt:null,reason:'Confirmed manually'});assert.equal(resolved.state,'resolved');
 assert.equal((await call('GET',path+'/history',owner)).rows.length,2);
 assert.equal((await call('GET',own.job+'?mode=commitments',owner)).rows.length,0);
 await assert.rejects(withTenant(pool,A,c=>c.query("UPDATE field_capture_notes SET original_text='altered' WHERE id=$1",[note.id])),{code:'42501'});
 await assert.rejects(withTenant(pool,B,c=>c.query("INSERT INTO field_capture_notes(id,company_id,job_id,actor_id,source,original_text,consent_confirmed) VALUES($1,$2,$3,'b-owner','manual_note','foreign',true)",[randomUUID(),A,own.job])),{code:'42501'});
 await assert.rejects(db.query("INSERT INTO field_capture_notes(id,company_id,job_id,visit_id,actor_id,source,original_text,consent_confirmed) VALUES($1,$2,$3,$4,'a-owner','manual_note','wrong visit',true)",[randomUUID(),A,own.job,second.visit]),{code:'23503'});
 assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE 'business.field_capture.%'")).rows[0].n,3);
 console.log('FIELD_CAPTURE_HTTP_ACCEPTANCE_OK');
}finally{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await db.end();await scratch.drop();}
