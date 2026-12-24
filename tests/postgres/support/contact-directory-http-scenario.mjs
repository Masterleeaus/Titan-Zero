import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { createScratchDatabase,enabled,ensureRestrictedRole,readMigration } from './tenancy-migration-chain.mjs';
assert.ok(enabled);
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const scratch=await createScratchDatabase(),setup=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
  await setup.connect();await ensureRestrictedRole(setup);
  // Real native migrations plus the relevant legacy campaign schema/tenant columns
  // (the full 0000/0055 migration is independently exercised by the fresh-boot CI).
  await setup.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL,email text NOT NULL,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE campaigns(id varchar PRIMARY KEY,company_id uuid,user_id varchar REFERENCES users(id),name text NOT NULL,deleted_at timestamp);
    CREATE TABLE contacts(id varchar PRIMARY KEY,company_id uuid,campaign_id varchar REFERENCES campaigns(id),first_name text NOT NULL,last_name text,email text,phone text,status text);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,user_id varchar,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text);
    CREATE TABLE leads(id varchar PRIMARY KEY,company_id uuid,user_id varchar,name text);
    CREATE TABLE calls(id varchar PRIMARY KEY,company_id uuid,user_id varchar,name text);`);
  for(const m of ['0017_user_company_memberships','0036_bridges_and_intake_leads','0041_company_invitations','0041a_company_registry','0044_clients_properties','0050_business_api_authority','0066_intake_lead_progression'])await setup.query(readMigration(m));
  await setup.query("GRANT USAGE ON SCHEMA public TO desk_app");
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const [id,name] of [['switcher','Switching admin'],['member','Alpha member'],['beta','Beta owner'],['revoked','Revoked'],['disabled','Disabled'],['deleted','Deleted']])
    await setup.query("INSERT INTO users(id,name,email) VALUES($1::varchar,$2,$1::varchar||'@example.test')",[id,name]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'; UPDATE users SET is_deleted=true WHERE id='deleted'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'admin'),('switcher',$2,'member'),('member',$1,'member'),('beta',$2,'owner'),('revoked',$1,'admin'),('disabled',$1,'admin'),('deleted',$1,'admin')`,[A,B]);
  await setup.query("INSERT INTO clients(company_id,name,email,phone) VALUES($1,'Alpha customer','a@example.test','111'),($2,'Beta customer','b@example.test','222')",[A,B]);
  await setup.query("INSERT INTO intake_leads(company_id,source,name,message,received_at) VALUES($1,'test','Alpha lead','hidden lead body',now()),($2,'test','Beta lead','hidden lead body',now())",[A,B]);
  await setup.query("INSERT INTO campaigns(id,company_id,user_id,name,deleted_at) VALUES('ca',$1,'member','Alpha campaign',null),('cb',$2,'switcher','Beta campaign',null),('deleted-campaign',$1,'switcher','Deleted campaign',now()),('old-campaign',null,'switcher','Old campaign',null)",[A,B]);
  await setup.query(`INSERT INTO contacts(id,company_id,campaign_id,first_name,phone,status) VALUES
    ('a-contact',$1,'ca','Alpha contact','111','pending'),('b-contact',$2,'cb','Beta contact','222','pending'),
    ('mismatch',$1,'cb','Mismatched contact','333','pending'),('deleted-contact',$1,'deleted-campaign','Deleted contact','333','pending'),
    ('old-contact',null,'old-campaign','Unscoped contact','333','pending')`,[A,B]);
  await setup.query("INSERT INTO leads VALUES('old-lead',$1,'switcher','Legacy lead')",[A]);
  await setup.query("INSERT INTO calls VALUES('old-call',$1,'switcher','Legacy call')",[A]);
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV='test';
  process.env.JWT_SECRET='disposable-contact-directory-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
  ({pool,authPool}=await import('../../../server/db.ts'));
  const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
  const {registerContactDirectoryRoutes}=await import('../../../server/routes/core/contact-directory-routes.ts');
  const app=express();registerContactDirectoryRoutes(app);
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
  const base='http://127.0.0.1:'+server.address().port+'/api/desk/contacts/';
  const token=(id,co)=>generateShortAccessToken(id,'admin',co);
  const admin=token('switcher',A),switched=token('switcher',B),member=token('member',A),owner=token('beta',B),revoked=token('revoked',A);
  async function read(path,auth,status=200,method='GET'){
    const response=await fetch(base+path,{method,headers:auth?{authorization:'Bearer '+auth,'X-Company-ID':B}:{}});
    assert.equal(response.status,status,method+' '+path);
    if(status===404)return;
    const body=await response.json();
    if(status===200){assert.equal(response.headers.get('cache-control'),'private, no-store');return body.data;}
  }
  for(const [category,name] of [['customers','Alpha customer'],['leads','Alpha lead'],['campaigns','Alpha contact']]){
    const data=await read(category,admin);
    assert.equal(data.companyId,A);assert.equal(data.actorId,'switcher');assert.equal(data.category,category);
    assert.deepEqual(data.rows.map(r=>r.name),[name]);assert.equal(data.nextCursor,null);
    assert.doesNotMatch(JSON.stringify(data),/hidden lead body|Legacy lead|Legacy call|Beta|Mismatched|Deleted contact|Unscoped/);
  }
  assert.deepEqual((await read('staff',admin)).rows.map(r=>r.id),['member','revoked','switcher']);
  assert.deepEqual((await read('customers',switched)).rows.map(r=>r.name),['Beta customer']);
  assert.deepEqual((await read('campaigns',owner)).rows.map(r=>r.name),['Beta contact']);
  assert.deepEqual((await read('leads',owner)).rows.map(r=>r.name),['Beta lead']);
  assert.deepEqual((await read('customers',member)).rows.map(r=>r.name),['Alpha customer']);
  for(const category of ['staff','leads','campaigns']){await read(category,member,403);await read(category,switched,403);}
  await read('customers',null,401);await read('customers','invalid',403);await read('customers',token('member',B),403);
  await read('customers',token('disabled',A),403);await read('customers',token('deleted',A),403);
  await read('staff',revoked);
  await setup.query("UPDATE user_company_memberships SET role='member' WHERE user_id='revoked' AND company_id=$1",[A]);
  await read('staff',revoked,403);
  await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
  await read('customers',revoked,403);
  await read('customers?companyId='+B,admin,400);await read('customers?search=a&search=b',admin,400);await read('customers?search=%00',admin,400);await read('customers?search=%1F',admin,400);await read('customers?search=%7F',admin,400);await read('customers?search='+('x'.repeat(101)),admin,400);
  assert.deepEqual((await read('customers?search=alpha',admin)).rows.map(r=>r.name),['Alpha customer']);
  assert.deepEqual((await read('customers?search=Beta',admin)).rows,[]);
  assert.deepEqual((await read('leads?search=Alpha%20lead',admin)).rows.map(r=>r.name),['Alpha lead']);
  assert.deepEqual((await read('staff?search=member%40example.test',admin)).rows.map(r=>r.id),['member']);
  assert.deepEqual((await read('campaigns?search=Alpha%20campaign',admin)).rows.map(r=>r.id),['a-contact']);
  assert.deepEqual((await read('campaigns?search=%25',admin)).rows,[]);await read('customers?cursor=a&cursor=b',admin,400);await read('unknown',admin,400);
  await read('campaigns',admin,404,'DELETE');
  for(let i=0;i<52;i++)await setup.query("INSERT INTO contacts(id,company_id,campaign_id,first_name,phone,status) VALUES($1,$2,'ca','Page contact','111','pending')",['page-'+String(i).padStart(3,'0'),A]);
  const first=await read('campaigns',admin),second=await read('campaigns?cursor='+first.nextCursor,admin);
  assert.equal(first.rows.length,50);assert.equal(second.rows.length,3);assert.equal(second.nextCursor,null);
  assert.equal(new Set([...first.rows,...second.rows].map(r=>r.id)).size,53);
  console.log('CONTACT_DIRECTORY_HTTP_ACCEPTANCE_OK');
}finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await setup.end();await scratch.drop();
}
