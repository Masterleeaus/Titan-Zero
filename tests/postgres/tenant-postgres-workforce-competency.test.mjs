import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createJobVisit,assignJobVisit,changeJobVisit,changeWorkOrder} from '../../server/modules/business/job-visit-store.mjs';
import {readJobRequirements,readJobStaffCompetencyPreview,setJobRequirement,readStaffCredentials,issueStaffCredential,revokeStaffCredential} from '../../server/workforce/courses/store/competency-store.mjs';
import {businessHandler} from '../../server/modules/business/business-http.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',U='33333333-3333-4333-8333-333333333333',V='44444444-4444-4444-8444-444444444444',C='55555555-5555-4555-8555-555555555555',D='66666666-6666-4666-8666-666666666666';
test('workforce competency evidence gates canonical assignment, revocation and visit start',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 await db.connect();
 try{
  await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  for(const m of ['0014_workforce_tool_tables','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0064_job_cost_assessments','0068_workforce_competency'])await db.query(readMigration(m));
  await db.query(readMigration('0068_workforce_competency'));
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES($1),($2),('owner'),('other-owner')",[U,V]);
  await db.query("INSERT INTO user_company_memberships VALUES($1,$3,'member'),($2,$3,'member'),('owner',$3,'owner'),('other-owner',$4,'owner')",[U,V,A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',11000,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const visit=(await scope(A,c=>createJobVisit(c,A,job,new Date('2030-01-01T00:00:00Z'),new Date('2030-01-01T01:00:00Z')))).id;
  async function invoke(co,actor,body,run,action,resource){
   const res={code:0,body:null,status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   await businessHandler({transact:scope,parse:()=>body,run,action,resource})({user:{id:actor,companyId:co}},res);
   return res;
  }
  const required={skillCode:'equipment-safety',required:true,expectedVersion:0};
  const requirement=(co,actor,body)=>invoke(co,actor,body,(c,company,i)=>setJobRequirement(c,company,job,i),'business.job.competency_requirement',data=>data.jobId);
  assert.equal((await requirement(A,U,required)).code,403);
  assert.equal((await requirement(B,'other-owner',required)).code,404);
  assert.equal((await requirement(A,'owner',required)).code,200);
  const assign=(staff)=>invoke(A,'owner',{},(c,co)=>assignJobVisit(c,co,job,visit,staff),'business.visit.assign',data=>data.id);
  assert.equal((await assign(U)).code,409);
  const proof={id:C,skillCode:required.skillCode,evidenceRef:'assessment-review-1',expiresAt:new Date('2031-01-01'),attested:true};
  const issue=(co,actor,staff,body)=>invoke(co,actor,body,(c,company,i)=>issueStaffCredential(c,company,staff,i,actor),'business.credential.issue',data=>data.id);
  assert.equal((await issue(A,U,U,proof)).code,403);
  assert.equal((await issue(B,'other-owner',U,proof)).code,409);
  assert.equal((await issue(A,'owner',U,{...proof,id:D,expiresAt:new Date('2029-01-01')})).code,200);
  assert.equal((await assign(U)).code,409); // expiry before scheduled visit end
  const preview=staff=>scope(A,c=>readJobStaffCompetencyPreview(c,A,job,staff));
  const short=await preview(U);
  assert.deepEqual(short.missing,[required.skillCode]);assert.equal(short.competencySatisfied,false);
  assert.equal(short.requiredThrough,'2030-01-01T01:00:00.000Z');assert.equal(short.assignmentAuthorized,false);
  assert.equal(await scope(B,c=>readJobStaffCompetencyPreview(c,B,job,U)),null);
  assert.equal((await issue(A,'owner',U,proof)).code,409); // same evidence cannot be reissued
  const valid={...proof,evidenceRef:'assessment-review-2'};
  assert.equal((await issue(A,'owner',U,valid)).code,200);
  assert.equal((await issue(A,'owner',U,valid)).code,200);
  assert.equal((await preview(U)).competencySatisfied,true);
  assert.deepEqual((await preview(V)).missing,[required.skillCode]);
  assert.equal((await assign(V)).code,409);
  assert.equal((await assign(U)).code,200);
  assert.equal((await requirement(A,'owner',{...required,required:false,expectedVersion:1})).code,409);
  await scope(A,c=>changeWorkOrder(c,A,job,'scheduled'));
  const revoke=(co,actor)=>invoke(co,actor,{},(c,company)=>revokeStaffCredential(c,company,U,C,actor),'business.credential.revoke',data=>data.id);
  assert.equal((await revoke(B,'other-owner')).code,404);
  assert.equal((await revoke(A,'owner')).code,200);
  assert.equal((await revoke(A,'owner')).code,200);
  assert.equal((await preview(U)).competencySatisfied,false);
  assert.deepEqual((await preview(U)).missing,[required.skillCode]);
  const arrive=()=>invoke(A,'owner',{},(c,co)=>changeJobVisit(c,co,job,visit,'arrived'),'business.visit.transition',data=>data.id);
  assert.equal((await arrive()).code,409);
  const current=await scope(A,c=>readStaffCredentials(c,A,U));
  assert.equal(current.rows.find(r=>r.id===C).state,'revoked');
  assert.deepEqual((await scope(B,c=>readStaffCredentials(c,B,U))).rows,[]);
  assert.equal(await scope(B,c=>readJobRequirements(c,B,job)),null);
  // Check actual restricted SQL, not only service-layer filtering.
  for(const table of ['workforce_job_requirements','workforce_staff_credentials']){
   assert.equal((await scope(B,c=>c.query('SELECT * FROM '+table))).rows.length,0);
   const meta=(await db.query("SELECT relrowsecurity AS enabled FROM pg_class WHERE oid=$1::regclass",[table])).rows[0];
   assert.equal(meta.enabled,true);
   assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='public' AND tablename=$1 AND policyname=$2",[table,table+'_tenant_boundary'])).rows[0].n,1);
  }
  assert.equal((await scope(B,c=>c.query("UPDATE workforce_job_requirements SET required=false,version=version+1 WHERE work_order_id=$1 RETURNING skill_code",[job]))).rows.length,0);
  assert.equal((await scope(B,c=>c.query("UPDATE workforce_staff_credentials SET revoked_at=now(),revoked_by='other-owner' WHERE id=$1 RETURNING id",[D]))).rows.length,0);
  await assert.rejects(scope(B,c=>c.query("INSERT INTO workforce_job_requirements(company_id,work_order_id,skill_code) VALUES($1,$2,'foreign')",[A,job])),error=>['23514','42501'].includes(error.code));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.credential.issue'")).rows[0].n,2);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='business.credential.revoke'")).rows[0].n,1);
  await db.query(readMigration('0068_workforce_competency'));
  await assert.rejects(db.query(readMigration('0068_workforce_competency','down')),/Preserve credential evidence/);await db.query('ROLLBACK');
  assert.equal((await scope(A,c=>readStaffCredentials(c,A,U))).rows.length,2);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
