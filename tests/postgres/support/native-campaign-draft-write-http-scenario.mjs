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
let server,pool,authPool,blocker;
try{
  await setup.connect();await setup.query(readMigration("0000_damp_spectrum"));
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL("../../../scripts/run-safe-migration.mjs",import.meta.url))],{env:{...process.env,DATABASE_URL:scratch.url},timeout:80000,maxBuffer:2*1024*1024});
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const id of ["switcher","manager2","member","revoked","disabled"])
    await setup.query("INSERT INTO users(id,name,email,password,plan_type) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only','fixture-paid')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('manager2',$1,'admin'),('member',$1,'member'),('revoked',$1,'admin'),('disabled',$1,'admin')`,[A,B]);
  await setup.query("INSERT INTO plans(name,display_name,description,monthly_price,max_campaigns) VALUES('free','Free','Fixture',0,1) ON CONFLICT(name) DO UPDATE SET max_campaigns=1");
  await setup.query("INSERT INTO plans(name,display_name,description,monthly_price,max_campaigns) VALUES('fixture-paid','Paid','Fixture',99,2)");
  await setup.query("INSERT INTO user_subscriptions(id,user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'paid-a-sub','switcher',$1,id,'active',(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes',(clock_timestamp() AT TIME ZONE 'UTC')+interval '5 minutes' FROM plans WHERE name='fixture-paid'",[A]);
  await setup.query("INSERT INTO campaigns(id,user_id,company_id,name,status,config,script) VALUES('configured','switcher',$1,'Existing configured','draft','{\"provider\":true}','KEEP ME')",[A]);
  const routeUrl=new URL(scratch.url);routeUrl.searchParams.set("options","-c timezone=Pacific/Kiritimati");process.env.DATABASE_URL=routeUrl.toString();delete process.env.AUTH_DATABASE_URL;
  process.env.NODE_ENV="test";process.env.JWT_SECRET="disposable-native-draft-write-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));assert.equal((await pool.query("SHOW TimeZone")).rows[0].TimeZone,"Pacific/Kiritimati");
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {preserveNativeContactsAuth}=await import("../../../server/plugins/team-management-adapter.ts");
  const {createCampaignCoreRoutes}=await import("../../../server/routes/campaign-core-routes.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co);
  const owner=token("switcher",A),switched=token("switcher",B),manager2=token("manager2",A),member=token("member",A),revoked=token("revoked",A);
  let pluginCalls=0,legacyCalls=0;
  const app=express();app.use(express.json());app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{pluginCalls++;req.headers.authorization="Bearer "+owner;req.teamMember={userId:"switcher"};next();}));
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  const forbidden=new Proxy({}, {get(){legacyCalls++;throw new Error("Legacy storage, provider or dispatch invoked");}});
  app.use(createCampaignCoreRoutes({storage:forbidden,db:forbidden,campaignExecutor:forbidden,authenticateToken,authenticateHybrid:authenticateToken}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port+"/api/campaigns";
  const draft=(name)=>({name,type:"Lead Qualification",goal:"Fixture goal"});
  async function req(method,path,auth,body,status,extra={}){
    const response=await fetch(base+path,{method,headers:{...(auth?{authorization:"Bearer "+auth}:{}),"x-company-id":B,...(body===undefined?{}:{"content-type":"application/json"}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();if(status!==undefined)assert.equal(response.status,status,method+path+JSON.stringify(data));
    if([200,201,400,403,404,503].includes(response.status)&&auth!==null&&auth!=="opaque")assert.equal(response.headers.get("cache-control"),"private, no-store");
    return {status:response.status,data};
  }
  const create=(auth,name,status)=>req("POST","",auth,draft(name),status);
  const archive=(auth,id,status)=>req("DELETE","/"+id,auth,undefined,status);
  const restore=(auth,id,status)=>req("PATCH","/"+id+"/restore",auth,undefined,status);
  const edit=(auth,id,name,status)=>req("PATCH","/"+id,auth,draft(name),status);
  await req("POST","",owner,{...draft("Injection"),companyId:B,agentId:"foreign",status:"scheduled"},400);
  await req("POST","",owner,{...draft("Invalid"),type:"Unknown"},400);
  await create(member,"Member",403);await create(null,"No auth",401);await create("opaque","Legacy",403);await create(token("disabled",A),"Disabled",403);
  await req("POST","",owner,draft("Rewrite"),403,{"x-fixture-legacy":"yes"});
  const first=(await create(owner,"Draft one",201)).data;assert.equal(first.companyId,A);assert.equal(first.userId,"switcher");assert.equal(first.status,"draft");
  const detail=(await req("GET","/"+first.id,owner,undefined,200)).data;assert.equal(detail.canManageDraft,true);assert.equal(detail.nativeMetadataDraft,true);assert.equal(detail.goal,"Fixture goal");
  assert.equal((await edit(owner,first.id,"Revised",200)).data.name,"Revised");
  await edit(switched,first.id,"Foreign",404);await edit(manager2,first.id,"Foreign actor",404);await edit(member,first.id,"Member",403);
  await req("PATCH","/"+first.id,owner,{...draft("Injection"),agentId:"foreign"},400);
  await edit(owner,"configured","No",503);await archive(owner,"configured",503);
  await archive(owner,first.id,200);await req("GET","/"+first.id,owner,undefined,404);
  assert.equal((await req("GET","/deleted",owner,undefined,200)).data[0].id,first.id);
  await restore(switched,first.id,404);await restore(owner,first.id,200);await archive(owner,first.id,200);
  const b=(await create(switched,"Free company",201)).data;assert.equal(b.companyId,B);await create(switched,"Global plan must not apply",403);
  // All managers consume one company-wide cap, including configured rows.
  const race=await Promise.all([create(owner,"Race owner"),create(manager2,"Race admin")]);assert.deepEqual(race.map(r=>r.status).sort(),[201,403]);
  const winner=race.find(r=>r.status===201).data,winnerToken=winner.userId==="switcher"?owner:manager2;
  await restore(owner,first.id,403);await archive(winnerToken,winner.id,200);await restore(owner,first.id,200);
  // A pre-existing child blocks metadata mutation even when counters are stale zero.
  await setup.query("INSERT INTO contacts(id,campaign_id,company_id,first_name,phone) VALUES('child',$1,$2,'Fixture','0412345678')",[first.id,A]);
  await edit(owner,first.id,"Blocked child",503);await archive(owner,first.id,503);
  assert.equal((await req("GET","/"+first.id,owner,undefined,200)).data.canManageDraft,false);
  // Ambiguous paid grants fall back to the company Free cap, not actor plan.
  await setup.query("UPDATE plans SET max_campaigns=4 WHERE name='fixture-paid'");
  await setup.query("INSERT INTO user_subscriptions(id,user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'ambiguous','switcher',$1,id,'active',(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes',(clock_timestamp() AT TIME ZONE 'UTC')+interval '5 minutes' FROM plans WHERE name='fixture-paid'",[A]);
  await create(owner,"Ambiguous",403);await setup.query("DELETE FROM user_subscriptions WHERE id='ambiguous'");
  const before=(await setup.query("SELECT count(*)::int n FROM campaigns")).rows[0].n;
  // Actual revoke race: transaction starts with JWT, waits on locked native membership,
  // then observes deletion on release rather than accepting stale token role.
  blocker=new pg.Client({connectionString:scratch.url});await blocker.connect();await blocker.query("BEGIN");
  await blocker.query("SELECT * FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1 FOR UPDATE",[A]);
  const revokedAttempt=create(revoked,"Revoked while waiting");
  async function waitForLock(pattern){for(let i=0;i<120;i++){const result=await setup.query("SELECT xact_start FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE $1 LIMIT 1",[pattern]);if(result.rows.length)return result.rows[0];await new Promise(r=>setTimeout(r,20));}throw new Error("Request did not reach expected row lock");}
  await waitForLock("%user_company_memberships%FOR SHARE%");await blocker.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);await blocker.query("COMMIT");await blocker.end();blocker=null;
  assert.equal((await revokedAttempt).status,403);
  // Grant qualified before real subscription-only lock wait but expired by release.
  const bound=(await setup.query("UPDATE user_subscriptions SET current_period_end=(clock_timestamp() AT TIME ZONE 'UTC')+interval '2 seconds' WHERE id='paid-a-sub' RETURNING current_period_end AT TIME ZONE 'UTC' AS expiry")).rows[0].expiry;
  blocker=new pg.Client({connectionString:scratch.url});await blocker.connect();await blocker.query("BEGIN");await blocker.query("SELECT id FROM user_subscriptions WHERE id='paid-a-sub' FOR UPDATE");
  const expiredAttempt=create(owner,"Expired while waiting");const waiting=await waitForLock("%user_subscriptions%FOR SHARE%");assert.ok(waiting.xact_start<bound);
  await setup.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.2)",[bound]);await blocker.query("COMMIT");await blocker.end();blocker=null;
  assert.equal((await expiredAttempt).status,403);
  assert.equal((await setup.query("SELECT count(*)::int n FROM campaigns")).rows[0].n,before);
  assert.equal(pluginCalls,0);assert.equal(legacyCalls,0);
  const preserved=(await setup.query("SELECT script,config,status,deleted_at FROM campaigns WHERE id='configured'")).rows[0];assert.equal(preserved.script,"KEEP ME");assert.equal(preserved.config.provider,true);assert.equal(preserved.deleted_at,null);
  const all=(await setup.query("SELECT * FROM campaigns WHERE config='{"+'"native_metadata_draft_v1":true'+"}'::jsonb")).rows;
  assert.equal(all.length,3);assert.ok(all.every(row=>row.status==="draft"&&row.agent_id===null&&row.phone_number_id===null&&row.sip_phone_number_id===null&&row.plivo_phone_number_id===null&&row.flow_id===null&&row.script===null&&row.scheduled_for===null&&!row.schedule_enabled&&!row.retry_enabled));
  for(const table of ["calls","plivo_calls","twilio_openai_calls","sip_calls","campaign_jobs","webhooks","webhook_subscriptions"]){assert.equal((await setup.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);}
  console.log("NATIVE_CAMPAIGN_DRAFT_WRITE_HTTP_ACCEPTANCE_OK");
}finally{
  if(blocker){await blocker.query("ROLLBACK").catch(()=>{});await blocker.end();}
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();await setup.end();await scratch.drop();
}
