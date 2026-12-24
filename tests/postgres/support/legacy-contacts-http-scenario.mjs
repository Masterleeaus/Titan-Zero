import assert from "node:assert/strict";
import express from "express";
import pg from "pg";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {createScratchDatabase,enabled,readMigration} from "./tenancy-migration-chain.mjs";
assert.ok(enabled);
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const scratch=await createScratchDatabase(),setup=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
  await setup.connect();
  // The complete real schema is needed because the legacy flat contact
  // projection selects the existing Drizzle contact/campaign shapes.
  await setup.query(readMigration("0000_damp_spectrum"));
  const runner=fileURLToPath(new URL("../../../scripts/run-safe-migration.mjs",import.meta.url));
  await promisify(execFile)(process.execPath,[runner],{env:{...process.env,DATABASE_URL:scratch.url},timeout:80000,maxBuffer:2*1024*1024});
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const id of ["switcher","member","foreign","disabled","deleted","revoked"])
    await setup.query("INSERT INTO users(id,name,email,password) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'; UPDATE users SET is_deleted=true WHERE id='deleted'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('member',$1,'member'),('foreign',$1,'admin'),('disabled',$1,'owner'),('deleted',$1,'owner'),('revoked',$1,'admin')`,[A,B]);
  await setup.query(`INSERT INTO campaigns(id,user_id,company_id,name,deleted_at) VALUES
    ('ca','switcher',$1,'Alpha campaign',null),('cb','switcher',$2,'Beta campaign',null),
    ('foreign-campaign','foreign',$1,'Foreign owner campaign',null),('deleted-campaign','switcher',$1,'Deleted campaign',now()),
    ('old-campaign','switcher',null,'Unscoped campaign',null)`,[A,B]);
  await setup.query(`INSERT INTO contacts(id,campaign_id,company_id,first_name,phone,email) VALUES
    ('contact-a','ca',$1,'Alpha contact','111','a@example.test'),('contact-b','cb',$2,'Beta contact','222','b@example.test'),
    ('mismatch','cb',$1,'Mismatch contact','999',null),('foreign-contact','foreign-campaign',$1,'Foreign contact','998',null),
    ('deleted-contact','deleted-campaign',$1,'Deleted contact','997',null),('old-contact','old-campaign',null,'Old contact','996',null)`,[A,B]);
  for(const [co,prefix] of [[A,"1"],[B,"2"],[null,"9"]]){
    await setup.query("INSERT INTO calls(id,user_id,company_id,phone_number) VALUES($1,'switcher',$2,$3)",["call-"+prefix,co,prefix+"01"]);
    await setup.query("INSERT INTO leads(id,user_id,company_id,source_type,first_name,phone) VALUES($1,'switcher',$2,'incoming',$3,$4)",["lead-"+prefix,co,"lead-"+prefix,prefix+"02"]);
    await setup.query("INSERT INTO twilio_openai_calls(id,user_id,company_id,from_number,to_number) VALUES($1,'switcher',$2,'000',$3)",["twilio-"+prefix,co,prefix+"03"]);
    await setup.query("INSERT INTO plivo_calls(id,user_id,company_id,from_number,to_number) VALUES($1,'switcher',$2,'000',$3)",["plivo-"+prefix,co,prefix+"04"]);
    await setup.query("INSERT INTO sip_trunks(id,user_id,company_id,name,engine,sip_host) VALUES($1,'switcher',$2,'Fixture trunk','openai-sip','example.invalid')",["trunk-"+prefix,co]);
    await setup.query("INSERT INTO sip_phone_numbers(id,sip_trunk_id,user_id,company_id,phone_number,engine) VALUES($1,$2,'switcher',$3,$4,'openai-sip')",["number-"+prefix,"trunk-"+prefix,co,prefix+"00"]);
    await setup.query("INSERT INTO sip_calls(id,user_id,company_id,engine,direction,from_number,to_number,sip_phone_number_id) VALUES($1,'switcher',$2,'openai-sip','outbound','000',$3,$4)",["sip-"+prefix,co,prefix+"05","number-"+prefix]);
  }
  await setup.query("INSERT INTO calls(id,user_id,company_id,campaign_id,phone_number) VALUES('bad-link','switcher',$1,'cb','991'),('foreign-call','foreign',$1,null,'992')",[A]);
  await setup.query("INSERT INTO leads(id,user_id,company_id,campaign_id,source_type,first_name,phone) VALUES('bad-lead','switcher',$1,'cb','campaign','Bad lead','993')",[A]);
  await setup.query("INSERT INTO twilio_openai_calls(id,user_id,company_id,campaign_id,from_number,to_number) VALUES('bad-twilio','switcher',$1,'cb','000','994')",[A]);
  await setup.query("INSERT INTO plivo_calls(id,user_id,company_id,campaign_id,from_number,to_number) VALUES('bad-plivo','switcher',$1,'cb','000','995')",[A]);
  await setup.query("INSERT INTO sip_calls(id,user_id,company_id,campaign_id,engine,direction,from_number,to_number,sip_phone_number_id) VALUES('bad-sip','switcher',$1,'cb','openai-sip','outbound','000','996','number-1')",[A]);
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV="test";
  process.env.JWT_SECRET="disposable-legacy-contacts-test-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {customerAccess}=await import("../../../server/routes/core/customer-access.ts");
  const {preserveNativeContactsAuth,isNativeContactsPath}=await import("../../../server/plugins/team-management-adapter.ts");
  const {storage,LegacyContactsAccessDenied}=await import("../../../server/storage.ts");
  await assert.rejects(storage.getUserContacts("member",A),LegacyContactsAccessDenied);
  await assert.rejects(storage.getUserContactsDeduplicated("switcher","invalid"),LegacyContactsAccessDenied);
  const {registerContactsToolsRoutes}=await import("../../../server/routes/core/contacts-tools-routes.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co);
  const owner=token("switcher",A),switched=token("switcher",B),member=token("member",A);
  const app=express();
  let pluginCalls=0;
  // Synthetic optional plugin tries to impersonate the owner for every request.
  // Production wrapper must not invoke it on either Contacts route family.
  app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{
    pluginCalls++; req.headers.authorization="Bearer "+owner;req.isTeamMember=true;req.teamMember={userId:"switcher"};next();
  }));
  // Synthetic upstream legacy flag (not a production HTTP trust input) must
  // independently be refused by the old route actor guard.
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  app.get("/api/other",(_req,res)=>res.json({ok:true}));
  // A sentinel matching the new native directory route family tests the adapter
  // without importing or altering the separately reviewed Contacts candidate.
  app.get("/api/desk/contacts/:category",authenticateToken,customerAccess(pool,true),(_req,res)=>res.json({ok:true}));
  registerContactsToolsRoutes(app);
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port;
  async function call(path,auth,status=200,method="GET",extra={}){
    const response=await fetch(base+path,{method,headers:{...(auth?{authorization:"Bearer "+auth}:{}),...extra}});
    const data=await response.json();
    assert.equal(response.status,status,method+" "+path+" "+JSON.stringify(data));
    if(status===200&&path.startsWith("/api/contacts"))assert.equal(response.headers.get("cache-control"),"private, no-store");
    return data;
  }
  for(const p of ["/contacts","/CONTACTS/deduplicated","/desk/contacts/customers","/api/contacts/x","/api/desk/contacts/x"])assert.equal(isNativeContactsPath(p),true);
  for(const p of ["/contact","/contacts-extra","/desk/contacts-extra","/other","/tools"])assert.equal(isNativeContactsPath(p),false);
  assert.deepEqual((await call("/api/contacts?companyId="+B,owner)).map(r=>r.id),["contact-a"]);
  assert.deepEqual((await call("/api/contacts?page=1&pageSize=1",switched)).data.map(r=>r.id),["contact-b"]);
  assert.equal((await call("/api/contacts?page=1&pageSize=1",switched)).pagination.totalItems,1);
  const a=await call("/api/contacts/deduplicated",owner),b=await call("/api/contacts/deduplicated",switched);
  assert.deepEqual(a.map(r=>r.phone).sort(),["101","102","103","104","105","111"]);
  assert.deepEqual(b.map(r=>r.phone).sort(),["201","202","203","204","205","222"]);
  assert.doesNotMatch(JSON.stringify(a),/Beta contact|Mismatch contact|Foreign contact|Deleted contact|Old contact/);
  assert.deepEqual((await call("/api/CONTACTS/DEDUPLICATED",owner)).map(r=>r.phone).sort(),["101","102","103","104","105","111"]);
  await call("/api/contacts/deduplicated",null,401);await call("/api/contacts/deduplicated","opaque-team-session",403);
  await call("/api/contacts/deduplicated",member,403);
  await call("/api/contacts/deduplicated",token("member",B),403);
  await call("/api/contacts/deduplicated",token("disabled",A),403);
  await call("/api/contacts/deduplicated",token("deleted",A),403);
  await call("/api/contacts/deduplicated",owner,403,"GET",{"x-fixture-legacy":"yes"});
  await call("/api/desk/contacts/customers","opaque-team-session",403);
  await call("/api/desk/contacts/customers",member,403);
  await call("/api/desk/contacts/customers",owner);
  assert.equal(pluginCalls,0);
  await call("/api/other","opaque-team-session");assert.equal(pluginCalls,1);
  await call("/api/contacts/deduplicated",token("revoked",A));
  await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
  await call("/api/contacts/deduplicated",token("revoked",A),403);
  await setup.query("UPDATE user_company_memberships SET role='member' WHERE user_id='switcher' AND company_id=$1",[B]);
  await call("/api/contacts",switched,403);
  const initial=Number((await setup.query("SELECT count(*) FROM contacts")).rows[0].count);
  for(const id of ["contact-a","contact-b","lead-1","call-101","not-present"])await call("/api/contacts/"+id,owner,410,"DELETE");
  assert.equal(Number((await setup.query("SELECT count(*) FROM contacts")).rows[0].count),initial);
  console.log("LEGACY_CONTACTS_HTTP_ACCEPTANCE_OK");
}finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();
  await setup.end();await scratch.drop();
}
