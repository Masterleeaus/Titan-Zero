// Disposable mounted history/hold only. No voice engines, external providers or real customer data.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
assert.ok(enabled);
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();await ensureRestrictedRole(db);
 // Relevant legacy columns from 0000/0055 and actual tenant RLS/current membership migrations.
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid,user_id varchar,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text);
 CREATE TABLE appointments(id varchar PRIMARY KEY,user_id varchar NOT NULL,company_id uuid,call_id varchar,contact_name varchar(255) NOT NULL,contact_phone varchar(50) NOT NULL,contact_email varchar(255),appointment_date date NOT NULL,appointment_time time NOT NULL,duration integer NOT NULL,service_name varchar(255),status varchar(50) DEFAULT 'scheduled' NOT NULL,notes text,status_reason varchar(500),metadata jsonb,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());
 CREATE TABLE appointment_settings(id varchar PRIMARY KEY,user_id varchar NOT NULL UNIQUE,company_id uuid,allow_overlapping boolean NOT NULL DEFAULT false,buffer_minutes integer NOT NULL DEFAULT 0,sync_to_google_calendar boolean NOT NULL DEFAULT false,working_hours jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0017_user_company_memberships','0031_tenant_rls_company_tables','0041_company_invitations','0041a_company_registry','0050_business_api_authority'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id,name) VALUES('owner','Owner'),('member','Member'),('beta','Beta'),('revoked','Revoked'),('disabled','Disabled')");
 await db.query("UPDATE users SET is_active=false WHERE id='disabled'");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES ('owner',$1,'owner'),('owner',$2,'member'),('member',$1,'member'),('beta',$2,'owner'),('revoked',$1,'admin'),('disabled',$1,'admin')",[A,B]);
 await db.query(`INSERT INTO appointments(id,user_id,company_id,contact_name,contact_phone,appointment_date,appointment_time,duration,metadata)
 VALUES ('alpha','owner',$1,'Alpha legacy','111','2026-01-01','09:00',60,'{"secret":"internal metadata"}'),
 ('other-owner','revoked',$1,'Different actor','222','2026-01-02','09:00',60,null),
 ('cross','owner',$2,'Wrong company','333','2026-01-03','09:00',60,null),
 ('beta','beta',$2,'Beta legacy','444','2026-01-04','09:00',60,null),
 ('unscoped','owner',null,'Unscoped','555','2026-01-05','09:00',60,null)`,[A,B]);
 await db.query("INSERT INTO appointment_settings(id,user_id,company_id,working_hours) VALUES('settings','owner',$1,$2::jsonb)",[A,JSON.stringify({monday:{start:"09:00",end:"17:00",enabled:true},unexpected:{private:"historical configuration metadata"}})]);
 const snapshot=async()=>JSON.stringify((await db.query("SELECT (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM appointments a) AS appointments,(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM appointment_settings s) AS settings,(SELECT count(*) FROM audit_logs) AS receipts")).rows[0]);
 const initial=await snapshot();
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-legacy-appointment-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
 ({pool,authPool}=await import('../../../server/db.ts'));
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {authenticateHybrid}=await import('../../../server/middleware/hybrid-auth.ts');
 const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
 const {registerAppointmentHistoryRoutes}=await import('../../../server/routes/flow-automation/appointment-history.ts');
 let transactions=0;
 const app=express();app.use(express.json());const router=express.Router();
 // A synthetic legacy parent-token request meets the exact post-hybrid shape
 // without enabling or invoking the retired team provider.
 app.use('/api/flow-automation',(req,res,next)=>{
  if(req.headers.authorization==='Bearer fixture-legacy-parent'){
   req.userId='owner';req.user={id:'owner',companyId:A,role:'user'};req.isTeamMember=true;return next();
  }
  return authenticateHybrid(req,res,next);
 },router);
 registerAppointmentHistoryRoutes(router,(companyId,run)=>{transactions++;return withTenant(pool,companyId,run);});
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const url='http://127.0.0.1:'+server.address().port+'/api/flow-automation';
 const token=(id,co)=>generateShortAccessToken(id,'admin',co);
 async function call(path,auth,status=200,method='GET',body){
  const response=await fetch(url+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body?{'content-type':'application/json'}:{}),'X-Company-ID':B},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(response.status,status,method+' '+path);
  const data=await response.json();return {data,headers:response.headers};
 }
 const owner=token('owner',A),member=token('member',A),other=token('beta',B),revoked=token('revoked',A),switched=token('owner',B);
 const alpha=await call('/appointments',owner);
 assert.equal(alpha.headers.get('cache-control'),'private, no-store');assert.deepEqual(alpha.data.map(x=>x.id),['alpha']);
 assert.equal(alpha.data[0].companyId,A);assert.equal(alpha.data[0].userId,'owner');
 assert.doesNotMatch(JSON.stringify(alpha.data),/internal metadata|Wrong company|Different actor|Unscoped|Beta legacy/);
 assert.deepEqual((await call('/appointments',other)).data.map(x=>x.id),['beta']);
 await call('/appointments',member,403);await call('/appointments',switched,403);await call('/appointments',token('disabled',A),403);
 await call('/appointments',null,401);await call('/appointments','fixture-legacy-parent',403);
 await call('/appointments?companyId='+B,owner,400);await call('/appointments?startDate=2026-02-30',owner,400);
 assert.deepEqual((await call('/appointments?startDate=2026-01-02',owner)).data,[]);
 const historySettings=(await call('/appointment-settings',owner)).data;
 assert.equal(historySettings.readOnly,true);assert.equal(historySettings.settings.id,'settings');
 assert.equal(Object.hasOwn(historySettings.settings,'workingHours'),false);
 assert.doesNotMatch(JSON.stringify(historySettings),/historical configuration metadata|unexpected/);
 assert.deepEqual((await call('/appointments',revoked)).data.map(x=>x.id),['other-owner']);
 await db.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);await call('/appointments',revoked,403);
 const before=transactions;
 for(const [method,p] of [['POST','/appointments'],['PATCH','/appointments/alpha'],['POST','/appointments/alpha/sync-calendar'],['DELETE','/appointments/alpha'],['PUT','/appointment-settings'],['POST','/appointments/sync']]){
  const response=await call(p,owner,410,method,{companyId:B,contactName:'synthetic'});
  assert.equal(response.data.code,'LEGACY_APPOINTMENT_WRITES_HELD');
  await call(p,member,410,method);await call(p,'fixture-legacy-parent',410,method);await call(p,null,401,method);
 }
 assert.equal(transactions,before,'no legacy mutation even opens tenant transaction');
 assert.equal(await snapshot(),initial,'all historical rows, settings and audit receipts unchanged');
 console.log('LEGACY_APPOINTMENT_HOLD_HTTP_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await db.end();await scratch.drop();
}
