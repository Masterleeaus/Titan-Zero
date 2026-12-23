import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import pg from 'pg';
import express from 'express';
import {register as registerTsx} from 'tsx/esm/api';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createNativeCockpitReader} from '../../server/routes/core/native-cockpit-read.ts';
import {createCockpitRouter} from '../../server/routes/cockpit-routes.ts';
import {customerAccess} from '../../server/routes/core/customer-access.ts';
import {requireCompanyScope} from '../../server/middleware/company-scope.ts';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const RUN_A='33333333-3333-4333-8333-333333333333',RUN_B='44444444-4444-4444-8444-444444444444';
test('fresh canonical migration and mounted scoped cockpit: owner/admin read, member/foreign deny, no approve action or private payload',{skip:!enabled,timeout:60000},async()=>{
 const scratch=await createScratchDatabase(),pool=new pg.Pool({connectionString:scratch.url,max:4});
 let server,realPool,unregisterTsx;
 try{
  await ensureRestrictedRole(pool);
  await pool.query(`CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
   CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
   CREATE TABLE user_company_memberships(user_id varchar NOT NULL,company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id));
   CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  // Extract exact canonical workforce table DDL, then the actual tenant migration.
  const ddl=readMigration('0055_fresh_install_schema_parity').match(/CREATE TABLE IF NOT EXISTS public\.workforce_runs\s*\([\s\S]*?\n\);/);
  assert.ok(ddl);await pool.query(ddl[0]);
  await pool.query(readMigration('0010b_approvals'));await pool.query(readMigration('0013_approvals_revoked_status'));
  await pool.query(readMigration('0031_tenant_rls_company_tables'));await pool.query(readMigration('0050_business_api_authority'));
  const pre=(await pool.query("SELECT has_table_privilege('desk_app','public.approvals','SELECT') AS p,has_table_privilege('desk_app','public.approval_rules','SELECT') AS r")).rows[0];
  assert.deepEqual(pre,{p:false,r:false});
  await pool.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await pool.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('member-a'),('owner-b'),('platform-admin')");
  await pool.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('member-a',$1,'member'),('owner-b',$2,'owner')",[A,B]);
  await pool.query("INSERT INTO workforce_runs(id,company_id,status,team,limits,budget_max_tokens,budget_max_tool_calls,retry,reason,created_at,updated_at) VALUES($1,$3,'failed','{\"coordinator\":\"operations\"}','{}',0,1,'{}','private-run-marker',now()-interval '5 hours',now()),($2,$4,'completed','{\"coordinator\":\"foreign-team\"}','{}',0,1,'{}','foreign-run-marker',now()-interval '5 hours',now())",[RUN_A,RUN_B,A,B]);
  await pool.query("INSERT INTO approvals(id,company_id,action,params,context,status,expires_at,created_at) VALUES('a-pending',$1,'customer_messages.draft','{\"private\":\"private-payload-marker\"}','{\"secret\":\"private-context-marker\"}','pending',(now() AT TIME ZONE 'UTC')+interval '4 hours',(now() AT TIME ZONE 'UTC')-interval '6 hours'),('b-pending',$2,'foreign.action','{}','{}','pending',(now() AT TIME ZONE 'UTC')+interval '4 hours',(now() AT TIME ZONE 'UTC')-interval '6 hours')",[A,B]);
  process.env.DATABASE_URL=scratch.url;process.env.NODE_ENV='test';process.env.JWT_SECRET='synthetic-cockpit-test-secret';delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
  // Only the mounted production auth/db imports need the repo's TSX resolver for
  // extensionless imports and aliases under CI's native Node transform-types runner.
  unregisterTsx=registerTsx();
  const {authenticateToken,generateShortAccessToken}=await import('../../server/middleware/auth.ts');
  const db=await import('../../server/db.ts');realPool=db.pool;
  const app=express();app.use(express.json());
  app.use(createCockpitRouter({nativeRead:createNativeCockpitReader(pool)},{authenticate:authenticateToken,requireCompanyScope:requireCompanyScope(),requireApprover:customerAccess(pool,true)}));
  server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  const auth=(id,co,role='user')=>generateShortAccessToken(id,role,co);
  const owner=auth('owner-a',A),admin=auth('admin-a',A),member=auth('member-a',A,'admin'),foreign=auth('owner-b',A,'admin'),platform=auth('platform-admin',A,'super_admin');
  const request=(path,token=owner,host='titanzero.pro',method='GET',extra={})=>new Promise((resolve,reject)=>{
   const req=http.request({host:'127.0.0.1',port:server.address().port,path,method,headers:{Host:host,...(token?{Authorization:'Bearer '+token}:{}),...extra}},res=>{
    let body='';res.on('data',c=>body+=c);res.on('end',()=>{resolve({status:res.statusCode,body,headers:res.headers});});
   });req.on('error',reject);req.end();
  });
  assert.equal((await request('/api/workforce/activity')).status,503,'fresh schema before correction fails closed');
  await pool.query(readMigration('0093_approvals_tenant_authority'));await pool.query(readMigration('0093_approvals_tenant_authority'));
  const mode=await request('/api/desk-mode');assert.equal(mode.status,200);assert.deepEqual(JSON.parse(mode.body),{mode:'workforce',source:'host'});
  for(const path of ['/api/workforce/activity','/api/workforce/review-inbox']){
   for(const token of [owner,admin]){
    const result=await request(path+'?companyId='+B,token);
    assert.equal(result.status,200,result.body);assert.equal(result.headers['cache-control'],'private, no-store');
    const data=JSON.parse(result.body);assert.equal(data.runsSource,'runs_table');assert.ok(data.items.some(i=>i.id.includes(RUN_A)));
    assert.ok(data.items.some(i=>i.id.includes('a-pending')),path+' '+result.body);assert.ok(!result.body.includes(RUN_B));
    for(const marker of ['foreign-team','foreign.action','private-payload-marker','private-context-marker','private-run-marker','suggestedAction'])assert.ok(!result.body.includes(marker),marker);
   }
   for(const token of [member,foreign,platform])assert.equal((await request(path,token)).status,403);
   assert.equal((await request(path,null)).status,401);
   assert.equal((await request(path,owner,'unknown.example','GET',{'X-Forwarded-Host':'titanzero.pro'})).status,404);
   assert.equal((await request(path,owner,'titanzero.pro','POST')).status,404);
  }
  await pool.query("UPDATE user_company_memberships SET role='member' WHERE user_id='owner-a'");
  assert.equal((await request('/api/workforce/activity',owner)).status,403);
  await pool.query("UPDATE user_company_memberships SET role='owner' WHERE user_id='owner-a'");
  // No manual grants in fixture. Real restricted read/write policy prevents foreign access,
  // retains canonical trusted approval/rule verbs and forbids approval deletion.
  await withTenant(pool,A,async db=>{
   assert.equal((await db.query("SELECT count(*)::int AS n FROM approvals")).rows[0].n,1);
   assert.equal((await db.query("UPDATE approvals SET status='approved' WHERE id='b-pending'")).rowCount,0);
   await db.query("INSERT INTO approval_rules(company_id,name) VALUES($1,'synthetic rule')",[A]);
   assert.equal((await db.query("UPDATE approval_rules SET name='synthetic renamed'")).rowCount,1);
   assert.equal((await db.query("DELETE FROM approval_rules")).rowCount,1);
  },{appRole:'desk_app'});
  await assert.rejects(withTenant(pool,A,db=>db.query("INSERT INTO approvals(company_id,action,expires_at) VALUES($1,'foreign',now()+interval '1 day')",[B]),{appRole:'desk_app'}),{code:'42501'});
  await assert.rejects(withTenant(pool,A,db=>db.query("DELETE FROM approvals WHERE id='a-pending'"),{appRole:'desk_app'}),{code:'42501'});
  const preserved=(await pool.query("SELECT id,status FROM approvals ORDER BY id")).rows;
  assert.deepEqual(preserved,[{id:'a-pending',status:'pending'},{id:'b-pending',status:'pending'}]);
 }finally{if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});await realPool?.end();await pool.end();await scratch.drop();unregisterTsx?.();}
});
