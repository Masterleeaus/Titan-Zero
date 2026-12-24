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
  await setup.query(readMigration("0000_damp_spectrum"));
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL("../../../scripts/run-safe-migration.mjs",import.meta.url))],{env:{...process.env,DATABASE_URL:scratch.url},timeout:80000,maxBuffer:2*1024*1024});
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const id of ["switcher","member","foreign","revoked","disabled","large"])
    await setup.query("INSERT INTO users(id,name,email,password) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('member',$1,'member'),('foreign',$1,'admin'),
    ('revoked',$1,'admin'),('disabled',$1,'owner'),('large',$1,'admin')`,[A,B]);
  await setup.query(`INSERT INTO campaigns(id,user_id,company_id,name,deleted_at,config,error_message,script,created_at) VALUES
    ('ca','switcher',$1,'Alpha',null,'{"private":"PROVIDER_SECRET"}','PROVIDER_SECRET','PROVIDER_SECRET','2026-01-02'),
    ('ca-old','switcher',$1,'Alpha older',null,null,null,null,'2026-01-01'),
    ('cb','switcher',$2,'Beta private',null,null,null,null,'2026-01-02'),
    ('arch-a','switcher',$1,'Alpha archived',now(),null,null,null,'2026-01-02'),
    ('arch-b','switcher',$2,'Beta archived',now(),null,null,null,'2026-01-02'),
    ('foreign','foreign',$1,'Other actor',null,null,null,null,'2026-01-02'),
    ('revoked','revoked',$1,'Revoked actor',null,null,null,null,'2026-01-02'),
    ('disabled','disabled',$1,'Disabled actor',null,null,null,null,'2026-01-02'),
    ('no-scope','switcher',null,'No scope',null,null,null,null,'2026-01-02')`,[A,B]);
  await setup.query("UPDATE campaigns SET status='PRIVATE provider phone +61400000000' WHERE id='ca-old'");
  await setup.query("INSERT INTO campaigns(id,user_id,company_id,name) SELECT 'large-'||n,'large',$1,'Fixture' FROM generate_series(1,10001) n",[A]);
  process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV="test";
  process.env.JWT_SECRET="disposable-campaign-core-read-test-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {preserveNativeContactsAuth,isNativeCampaignCorePath}=await import("../../../server/plugins/team-management-adapter.ts");
  const {createCampaignContactRoutes}=await import("../../../server/routes/campaign-contacts-routes.ts");
  const {createCampaignCoreRoutes}=await import("../../../server/routes/campaign-core-routes.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co);
  const owner=token("switcher",A),switched=token("switcher",B),member=token("member",A),revoked=token("revoked",A);
  let pluginCalls=0,legacyCalls=0;
  const app=express();app.use(express.json());
  app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{pluginCalls++;req.headers.authorization="Bearer "+owner;req.teamMember={userId:"switcher"};next();}));
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  const forbidden=new Proxy({}, {get(){legacyCalls++;throw new Error("Legacy storage, provider or dispatch was invoked");}});
  const ctx={storage:forbidden,authenticateToken,authenticateHybrid:authenticateToken,campaignExecutor:forbidden,contactUploadService:forbidden,db:forbidden};
  app.use(createCampaignCoreRoutes(ctx));app.use(createCampaignContactRoutes(ctx));app.get("/api/other",(_req,res)=>res.json({ok:true}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port;
  async function request(path,auth,status=200,method="GET",extra={}){
    const response=await fetch(base+path,{method,headers:{...(auth?{authorization:"Bearer "+auth}:{}),"x-company-id":B,"content-type":"application/json",...extra},...(["POST","PATCH"].includes(method)?{body:JSON.stringify({companyId:B,userId:"foreign",name:"Unsafe"})}:{})});
    assert.equal(response.status,status,method+" "+path);
    if(path.toLowerCase().includes("/campaigns")&&(status===200||status===503))assert.equal(response.headers.get("cache-control"),"private, no-store");
    return method==="HEAD"?null:response.json();
  }
  assert.deepEqual((await request("/api/campaigns?companyId="+B,owner)).map(r=>r.id),["ca","ca-old"]);
  assert.deepEqual((await request("/api/campaigns",switched)).map(r=>r.id),["cb"]);
  assert.deepEqual((await request("/api/campaigns/deleted",owner)).map(r=>r.id),["arch-a"]);
  assert.deepEqual((await request("/api/campaigns/deleted",switched)).map(r=>r.id),["arch-b"]);
  const page=await request("/api/campaigns?page=2&pageSize=1",owner);assert.deepEqual(page.data.map(r=>r.id),["ca-old"]);assert.equal(page.data[0].status,"unknown");assert.doesNotMatch(JSON.stringify(page),/PRIVATE|61400000000/);assert.deepEqual(page.pagination,{page:2,pageSize:1,totalItems:2,totalPages:2});
  await request("/api/campaigns?page=-1",owner,400);await request("/api/campaigns?pageSize=101",owner,400);await request("/api/campaigns?page=1&page=2",owner,400);
  const detail=await request("/api/campaigns/ca",owner);assert.equal(detail.companyId,A);assert.equal(detail.userId,"switcher");assert.doesNotMatch(JSON.stringify(detail),/PROVIDER_SECRET|batchJob|config|errorMessage|script/);
  await request("/API/CAMPAIGNS/ca/",owner);await request("/api/campaigns/ca",owner,200,"HEAD");
  for(const id of ["cb","arch-a","foreign","no-scope","responses"])await request("/api/campaigns/"+id,owner,404);
  await request("/api/campaigns/ca",switched,404);
  for(const path of ["/api/campaigns","/api/campaigns/deleted","/api/campaigns/ca"]){
    await request(path,member,403);await request(path,null,401);await request(path,"opaque-team",403);
    await request(path,owner,403,"GET",{"x-fixture-legacy":"yes"});await request(path,token("disabled",A),403);
  }
  await request("/api/campaigns",token("large",A),413);
  await request("/api/campaigns",revoked);await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
  await request("/api/campaigns",revoked,403);await request("/api/campaigns/revoked",revoked,403);
  for(const [method,path,foreignPath] of [["POST","/api/campaigns",null],["PATCH","/api/campaigns/ca","/api/campaigns/cb"],["DELETE","/api/campaigns/ca","/api/campaigns/cb"],["PATCH","/api/campaigns/arch-a/restore","/api/campaigns/arch-b/restore"],["GET","/api/campaigns/ca/batch","/api/campaigns/cb/batch"]]){
    const refusal=await request(path,owner,method==="POST"?400:503,method);assert.match(refusal.error,method==="POST"?/Only name, type and goal/:/remain held|temporarily unavailable/);
    if(foreignPath)await request(foreignPath,owner,404,method);
    await request(path,member,403,method);await request(path,null,401,method);await request(path,"opaque-team",403,method);
    await request(path,owner,403,method,{"x-fixture-legacy":"yes"});
  }
  assert.equal(pluginCalls,0);assert.equal(legacyCalls,0);
  assert.equal(isNativeCampaignCorePath("POST","/campaigns/ca/execute"),false);assert.equal(isNativeCampaignCorePath("POST","/campaigns/ca/batch/retry"),false);
  await request("/api/other","opaque-team");assert.equal(pluginCalls,1);
  const after=await setup.query("SELECT id,name,deleted_at FROM campaigns WHERE id IN ('ca','arch-a') ORDER BY id");
  assert.equal(after.rows[0].id,"arch-a");assert.ok(after.rows[0].deleted_at);assert.equal(after.rows[1].name,"Alpha");assert.equal(after.rows[1].deleted_at,null);
  assert.equal((await setup.query("SELECT count(*)::int n FROM campaigns")).rows[0].n,10010);
  console.log("NATIVE_CAMPAIGN_CORE_READ_HTTP_ACCEPTANCE_OK");
}finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await setup.end();await scratch.drop();
}
