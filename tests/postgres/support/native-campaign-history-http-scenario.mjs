import assert from "node:assert/strict";
import express from "express";
import pg from "pg";
import Papa from "papaparse";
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
  for(const id of ["switcher","member","foreign","revoked","disabled","deleted"])
    await setup.query("INSERT INTO users(id,name,email,password) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'; UPDATE users SET is_deleted=true WHERE id='deleted'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('member',$1,'member'),('foreign',$1,'admin'),
    ('revoked',$1,'admin'),('disabled',$1,'owner'),('deleted',$1,'admin')`,[A,B]);
  await setup.query(`INSERT INTO campaigns(id,user_id,company_id,name,deleted_at) VALUES
    ('ca','switcher',$1,'Alpha',null),('cb','switcher',$2,'Beta',null),
    ('other-a','switcher',$1,'Other A',null),('foreign','foreign',$1,'Foreign actor',null),
    ('revoked','revoked',$1,'Revoked actor',null),('disabled','disabled',$1,'Disabled actor',null),
    ('deleted','switcher',$1,'Deleted',now()),('no-scope','switcher',null,'No scope',null),
    ('large','switcher',$1,'Large history',null)`,[A,B]);
  const maliciousName='=HYPERLINK("https://example.invalid","x"),\r\n@SUM(1,2)';
  await setup.query(`INSERT INTO contacts(id,campaign_id,company_id,first_name,last_name,phone,email) VALUES
    ('a','ca',$1,$3,'Name','+61412345678','@formula.example'),('b','cb',$2,'Beta private',null,'+61499999999','b@example.test'),
    ('wrong-co','ca',$2,'Wrong company',null,'+61488888888','wrong@example.test'),
    ('other-contact','other-a',$1,'Other campaign',null,'+61477777777','other@example.test')`,[A,B,maliciousName]);
  // Four real provider rows per company, plus malformed actor/tenant/contact links.
  for(const [co,campaign,contact,prefix] of [[A,"ca","a","a"],[B,"cb","b","b"]]){
    await setup.query(`INSERT INTO calls(id,user_id,company_id,campaign_id,contact_id,phone_number,status,duration,started_at,ended_at,classification,sentiment,transcript,ai_summary,recording_url)
      VALUES($1,'switcher',$2,$3,$4,'secret-phone','completed',11,'2026-01-02 10:00:00','2026-01-02 10:00:11','hot','positive','SECRET transcript','SECRET summary','https://example.invalid/secret-recording')`,["el-"+prefix,co,campaign,contact]);
    await setup.query(`INSERT INTO plivo_calls(id,user_id,company_id,campaign_id,contact_id,from_number,to_number,status,duration,started_at,classification,transcript,ai_summary,recording_url)
      VALUES($1,'switcher',$2,$3,$4,'000','secret-phone','completed',12,'2026-01-02 10:01:00','warm','SECRET plivo transcript','SECRET plivo summary','https://example.invalid/secret-plivo')`,["plivo-"+prefix,co,campaign,contact]);
    await setup.query(`INSERT INTO twilio_openai_calls(id,user_id,company_id,campaign_id,contact_id,from_number,to_number,status,duration,started_at,classification,transcript,ai_summary,recording_url)
      VALUES($1,'switcher',$2,$3,$4,'000','secret-phone','=formula',13,'2026-01-02 10:02:00','cold','SECRET twilio transcript','SECRET twilio summary','https://example.invalid/secret-twilio')`,["twilio-"+prefix,co,campaign,contact]);
    await setup.query("INSERT INTO sip_trunks(id,user_id,company_id,name,engine,sip_host) VALUES($1,'switcher',$2,'Fixture trunk','openai-sip','example.invalid')",["trunk-"+prefix,co]);
    await setup.query("INSERT INTO sip_phone_numbers(id,sip_trunk_id,user_id,company_id,phone_number,engine) VALUES($1,$2,'switcher',$3,$4,'openai-sip')",["number-"+prefix,"trunk-"+prefix,co,prefix+"00"]);
    await setup.query(`INSERT INTO sip_calls(id,user_id,company_id,campaign_id,contact_id,engine,direction,from_number,to_number,sip_phone_number_id,status,duration_seconds,started_at,classification,transcript,ai_summary,recording_url)
      VALUES($1,'switcher',$2,$3,$4,'openai-sip','outbound','000','secret-phone',$5,'completed',14,'2026-01-02 10:03:00','lost','{"private":"SECRET sip transcript"}','SECRET sip summary','https://example.invalid/secret-sip')`,["sip-"+prefix,co,campaign,contact,"number-"+prefix]);
  }
  // The model/provider may store freeform PII in fields named like enums.
  // Exercise every unsafe field and exact, not substring, category matching.
  await setup.query("UPDATE sip_calls SET engine='PRIVATE engine alice@example.test',status='PRIVATE +61400000000',classification='hot PRIVATE Alice',sentiment='positive PRIVATE Alice' WHERE id='sip-b'");
  await setup.query("UPDATE plivo_calls SET status='no-answer',sentiment='neutral' WHERE id='plivo-a'");
  await setup.query("UPDATE twilio_openai_calls SET sentiment='negative' WHERE id='twilio-a'");
  await setup.query(`INSERT INTO calls(id,user_id,company_id,campaign_id,contact_id,status) VALUES
    ('valid-no-contact','switcher',$1,'ca',null,'completed'),('wrong-actor','foreign',$1,'ca','a','completed'),
    ('wrong-company','switcher',$2,'ca','a','completed'),('null-company','switcher',null,'ca','a','completed'),
    ('null-actor',null,$1,'ca','a','completed'),('foreign-contact','switcher',$1,'ca','wrong-co','completed'),
    ('other-campaign-contact','switcher',$1,'ca','other-contact','completed')`,[A,B]);
  await setup.query("INSERT INTO plivo_calls(id,user_id,company_id,campaign_id,contact_id,from_number,to_number) VALUES('bad-plivo','switcher',$1,'ca','b','000','999')",[A]);
  await setup.query("INSERT INTO twilio_openai_calls(id,user_id,company_id,campaign_id,contact_id,from_number,to_number) VALUES('bad-twilio','switcher',$1,'ca','other-contact','000','999')",[A]);
  await setup.query("INSERT INTO sip_calls(id,user_id,company_id,campaign_id,contact_id,engine,direction,sip_phone_number_id) VALUES('bad-sip','switcher',$1,'ca','wrong-co','openai-sip','outbound','number-a')",[A]);
  await setup.query("INSERT INTO calls(id,user_id,company_id,campaign_id,status) SELECT 'large-'||i,'switcher',$1,'large','completed' FROM generate_series(1,10001) i",[A]);
  const typeRows=await setup.query("SELECT table_name,data_type FROM information_schema.columns WHERE table_name IN ('calls','plivo_calls','twilio_openai_calls','sip_calls') AND column_name='started_at'");
  assert.equal(typeRows.rows.length,4);assert.ok(typeRows.rows.every(r=>r.data_type==="timestamp without time zone"));
  const routeUrl=new URL(scratch.url);routeUrl.searchParams.set("options","-c timezone=Pacific/Kiritimati");
  process.env.DATABASE_URL=routeUrl.toString();delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV="test";
  process.env.JWT_SECRET="disposable-campaign-history-test-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));
  assert.equal((await pool.query("SHOW TimeZone")).rows[0].TimeZone,"Pacific/Kiritimati");
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {preserveNativeContactsAuth,isNativeContactsPath}=await import("../../../server/plugins/team-management-adapter.ts");
  const {createCampaignContactRoutes}=await import("../../../server/routes/campaign-contacts-routes.ts");
  const {createCampaignCoreRoutes}=await import("../../../server/routes/campaign-core-routes.ts");
  const {storage}=await import("../../../server/storage.ts");
  const {campaignCsvText}=await import("../../../server/modules/campaigns/native-campaign-history.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co);
  const owner=token("switcher",A),switched=token("switcher",B),member=token("member",A),revoked=token("revoked",A);
  let pluginCalls=0;
  const app=express();
  app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{pluginCalls++;req.headers.authorization="Bearer "+owner;req.teamMember={userId:"switcher"};next();}));
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  const ctx={storage,authenticateToken,authenticateHybrid:authenticateToken,campaignExecutor:{},contactUploadService:{},db:{}};
  app.use(createCampaignCoreRoutes(ctx));app.use(createCampaignContactRoutes(ctx));app.get("/api/other",(_req,res)=>res.json({ok:true}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port;
  async function request(path,auth,status=200,extra={}){
    const response=await fetch(base+path,{headers:{...(auth?{authorization:"Bearer "+auth}:{}),"x-company-id":B,...extra}});
    assert.equal(response.status,status,path);
    if(status===200&&path.includes("/export")){
      assert.match(response.headers.get("content-type"),/text\/csv/);assert.equal(response.headers.get("cache-control"),"private, no-store");
      assert.match(response.headers.get("content-disposition"),/^attachment; filename="campaign-[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}\.csv"$/);
      return response.text();
    }
    const data=await response.json();
    if(status===200&&path.includes("/calls"))assert.equal(response.headers.get("cache-control"),"private, no-store");
    return data;
  }
  const ids=["el-a","plivo-a","sip-a","twilio-a","valid-no-contact"];
  const history=await request("/api/campaigns/ca/calls?companyId="+B,owner);
  assert.deepEqual(history.map(r=>r.id).sort(),ids);
  assert.deepEqual(history.map(r=>r.id),["sip-a","twilio-a","plivo-a","el-a","valid-no-contact"]);
  assert.equal(history.find(r=>r.id==="el-a").startedAt,"2026-01-02T10:00:00.000Z");
  for(const row of history)assert.deepEqual(Object.keys(row).sort(),["id","contactId","status","duration","startedAt","endedAt","classification","sentiment","engine"].sort());
  assert.doesNotMatch(JSON.stringify(history),/SECRET|secret-phone|Wrong company|Beta private/);
  assert.deepEqual(history.map(r=>[r.id,r.status,r.classification,r.sentiment,r.engine]),[
    ["sip-a","completed","lost",null,"openai-sip"],["twilio-a","unknown","cold","negative","twilio-openai"],
    ["plivo-a","no-answer","warm","neutral","plivo"],["el-a","completed","hot","positive","elevenlabs"],
    ["valid-no-contact","completed",null,null,"elevenlabs"],
  ]);
  assert.doesNotMatch(JSON.stringify(history),/=formula/);
  const historyB=await request("/api/campaigns/cb/calls",switched);
  assert.deepEqual(historyB.map(r=>r.id).sort(),["el-b","plivo-b","sip-b","twilio-b"]);
  const unsafe=historyB.find(r=>r.id==="sip-b");
  assert.deepEqual([unsafe.status,unsafe.classification,unsafe.sentiment,unsafe.engine],["unknown",null,null,"unknown"]);
  assert.doesNotMatch(JSON.stringify(historyB),/PRIVATE|alice@example.test|61400000000|=formula/);
  for(const path of ["/calls","/export"]){
    await request("/api/campaigns/cb"+path,owner,404);await request("/api/campaigns/ca"+path,switched,404);
    await request("/api/campaigns/foreign"+path,owner,404);await request("/api/campaigns/deleted"+path,owner,404);await request("/api/campaigns/no-scope"+path,owner,404);
    await request("/api/campaigns/ca"+path,member,403);await request("/api/campaigns/ca"+path,null,401);await request("/api/campaigns/ca"+path,"opaque-team",403);
    await request("/api/campaigns/disabled"+path,token("disabled",A),403);await request("/api/campaigns/ca"+path,owner,403,{"x-fixture-legacy":"yes"});
    await request("/api/campaigns/large"+path,owner,413);
  }
  const csv=await request("/api/campaigns/ca/export",owner);
  assert.doesNotMatch(csv,/SECRET|secret-phone|Beta private|Wrong company|Other campaign|recording|Transcript|AI Summary/);
  const parsed=Papa.parse(csv,{header:true});assert.equal(parsed.errors.length,0);
  assert.equal(parsed.data.length,5);assert.equal(parsed.meta.fields.length,10);
  assert.equal(parsed.data[0]["Contact Name"],"'=HYPERLINK(\"https://example.invalid\",\"x\"),  @SUM(1,2) Name");
  assert.equal(parsed.data[0]["Call Started"],"'2026-01-02T10:03:00.000Z");
  assert.equal(parsed.data[0]["Phone Number"],"'+61412345678");assert.equal(parsed.data[0]["Email"],"'@formula.example");
  assert.equal(parsed.data.find(r=>r.Engine==="'twilio-openai")["Call Status"],"'unknown");
  assert.equal(parsed.data.at(-1)["Contact Name"],"");
  for(const row of parsed.data)for(const [key,value] of Object.entries(row))if(key!=="Duration (seconds)"&&value)assert.equal(value[0],"'");
  for(const value of ["=1","+2","-1","@SUM(1)","\t=1","\r\n=1","  =1","＝1","＋1","−1","＠1",'x,"\n=2']){
    const text=Papa.parse(campaignCsvText(value),{delimiter:","});assert.equal(text.errors.length,0);assert.equal(text.data.length,1);assert.equal(text.data[0].length,1);assert.equal(text.data[0][0][0],"'");
  }
  const csvB=await request("/api/campaigns/cb/export",switched);
  assert.match(csvB,/Beta private/);assert.doesNotMatch(csvB,/HYPERLINK|@formula.example|PRIVATE|alice@example.test|61400000000|=formula/);
  const csvBParsed=Papa.parse(csvB,{header:true});assert.equal(csvBParsed.errors.length,0);
  const unsafeCsv=csvBParsed.data.find(r=>r.Engine==="'unknown");
  assert.deepEqual([unsafeCsv["Call Status"],unsafeCsv["Lead Classification"],unsafeCsv.Sentiment],["'unknown","",""]);
  await request("/api/campaigns/revoked/calls",revoked);
  await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
  await request("/api/campaigns/revoked/calls",revoked,403);await request("/api/campaigns/revoked/export",revoked,403);
  assert.equal(pluginCalls,0);
  assert.equal(isNativeContactsPath("/campaigns/ca/calls"),true);assert.equal(isNativeContactsPath("/CAMPAIGNS/ca/EXPORT/"),true);
  assert.equal(isNativeContactsPath("/campaigns/ca/batch"),false);assert.equal(isNativeContactsPath("/campaigns/ca/execute"),false);
  await request("/api/other","opaque-team");assert.equal(pluginCalls,1);
  // Read-only paths did not mutate any provider/contact state.
  assert.equal((await setup.query("SELECT count(*)::int n FROM calls WHERE campaign_id='large'")).rows[0].n,10001);
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts")).rows[0].n,4);
  console.log("NATIVE_CAMPAIGN_HISTORY_HTTP_ACCEPTANCE_OK");
}finally{
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();
  await setup.end();await scratch.drop();
}
