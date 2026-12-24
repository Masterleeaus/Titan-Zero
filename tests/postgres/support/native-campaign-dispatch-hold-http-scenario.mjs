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
  await setup.connect();await setup.query(readMigration("0000_damp_spectrum"));
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL("../../../scripts/run-safe-migration.mjs",import.meta.url))],{env:{...process.env,DATABASE_URL:scratch.url},timeout:80000,maxBuffer:2*1024*1024});
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const id of ["switcher","member","foreign","revoked","disabled"])
    await setup.query("INSERT INTO users(id,name,email,password) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('member',$1,'member'),('foreign',$1,'admin'),('revoked',$1,'admin'),('disabled',$1,'owner')`,[A,B]);
  await setup.query(`INSERT INTO campaigns(id,user_id,company_id,name,status,batch_job_id,deleted_at) VALUES
    ('ca','switcher',$1,'Alpha active fixture','running','provider-fixture-id',null),('cb','switcher',$2,'Beta active fixture','running','provider-fixture-id-b',null),
    ('other','foreign',$1,'Other actor','running','provider-fixture-id-other',null),('revoked','revoked',$1,'Revoked actor','running',null,null),
    ('disabled','disabled',$1,'Disabled actor','running',null,null),('archived','switcher',$1,'Archived','running',null,now()),
    ('no-scope','switcher',null,'No scope','draft',null,null),('draft','switcher',$1,'Inert draft','draft',null,null)`,[A,B]);
  const before=(await setup.query("SELECT id,status,batch_job_id,deleted_at FROM campaigns ORDER BY id")).rows;
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV="test";process.env.JWT_SECRET="disposable-campaign-dispatch-hold-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {preserveNativeContactsAuth,isNativeCampaignDispatchPath}=await import("../../../server/plugins/team-management-adapter.ts");
  const {createCampaignExecutionRoutes}=await import("../../../server/routes/campaign-execution-routes.ts");
  const {createCampaignContactRoutes}=await import("../../../server/routes/campaign-contacts-routes.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co),owner=token("switcher",A),switched=token("switcher",B),member=token("member",A),revoked=token("revoked",A);
  let pluginCalls=0,legacyCalls=0;
  const app=express();app.use(express.json());app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{pluginCalls++;req.headers.authorization="Bearer "+owner;req.teamMember={userId:"switcher"};next();}));
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  const forbidden=new Proxy({}, {get(){legacyCalls++;throw new Error("Legacy provider, storage, webhook or executor invoked");}});
  const ctx={storage:forbidden,authenticateToken,authenticateHybrid:authenticateToken,campaignExecutor:forbidden,webhookDeliveryService:forbidden,contactUploadService:forbidden,db:forbidden};
  app.use(createCampaignExecutionRoutes(ctx));app.use(createCampaignContactRoutes(ctx));app.get("/api/other",(_req,res)=>res.json({ok:true}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port;
  async function req(id,action,auth,status,method=action==="validate"?"GET":"POST",extra={},pathOverride){
    const path=pathOverride??`/api/campaigns/${id}/${action}`;
    const response=await fetch(base+path,{method,headers:{...(auth?{authorization:"Bearer "+auth}:{}),"x-company-id":B,"content-type":"application/json",...extra},...(method==="POST"?{body:JSON.stringify({phoneNumber:"+61400000000",companyId:B,userId:"foreign"})}:{})});
    assert.equal(response.status,status,method+path);if(status===503)assert.equal(response.headers.get("cache-control"),"private, no-store");
    return method==="HEAD"?null:response.json();
  }
  const actions=["validate","execute","cancel","retry","stop","pause","resume","test-call","batch/cancel","batch/retry"];
  for(const action of actions){
    const refusal=await req("ca",action,owner,503);assert.equal(refusal.code,"CAMPAIGN_PROVIDER_ACTION_HELD");assert.equal(refusal.action,action);assert.equal(refusal.externalActionTaken,false);
    assert.doesNotMatch(JSON.stringify(refusal),/provider-fixture-id|61400000000/);
    if(["cancel","stop","pause","batch/cancel"].includes(action))assert.match(refusal.error,/No provider stop request was sent.*verify its actual provider status/i);
    if(action==="validate"){assert.equal(refusal.valid,false);assert.equal(refusal.canStart,false);}
    await req("cb",action,switched,503);await req("draft",action,owner,503);
    for(const id of ["cb","other","archived","no-scope"])await req(id,action,owner,404);
    await req("ca",action,switched,404);await req("ca",action,member,403);await req("ca",action,null,401);await req("ca",action,"opaque",403);
    await req("ca",action,owner,403,undefined,{"x-fixture-legacy":"yes"});await req("disabled",action,token("disabled",A),403);
  }
  await req("ca","validate",owner,503,"HEAD");await req("ca","stop",owner,503,"POST",{},"/API/CAMPAIGNS/ca/STOP/");
  await req("revoked","stop",revoked,503);await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);await req("revoked","stop",revoked,403);
  assert.equal(pluginCalls,0);assert.equal(legacyCalls,0);
  assert.equal(isNativeCampaignDispatchPath("POST","/campaigns/ca/contacts/upload"),false);assert.equal(isNativeCampaignDispatchPath("GET","/campaigns/ca/calls"),false);
  assert.equal((await fetch(base+"/api/other",{headers:{authorization:"Bearer opaque"}})).status,200);assert.equal(pluginCalls,1);
  assert.deepEqual((await setup.query("SELECT id,status,batch_job_id,deleted_at FROM campaigns ORDER BY id")).rows,before);
  for(const table of ["calls","plivo_calls","twilio_openai_calls","sip_calls","campaign_jobs","webhooks","webhook_subscriptions"]){assert.equal((await setup.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);}
  console.log("NATIVE_CAMPAIGN_DISPATCH_HOLD_HTTP_ACCEPTANCE_OK");
}finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await setup.end();await scratch.drop();
}
