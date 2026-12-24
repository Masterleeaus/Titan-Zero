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
let server,pool,authPool,expiryBlocker;
try{
  await setup.connect();
  await setup.query(readMigration("0000_damp_spectrum"));
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL("../../../scripts/run-safe-migration.mjs",import.meta.url))],{env:{...process.env,DATABASE_URL:scratch.url},timeout:80000,maxBuffer:2*1024*1024});
  await setup.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
  for(const id of ["switcher","member","foreign","revoked","disabled"])
    await setup.query("INSERT INTO users(id,name,email,password,plan_type) VALUES($1::varchar,$1::varchar,$1::varchar||'@example.test','fixture-only','free')",[id]);
  await setup.query("UPDATE users SET is_active=false WHERE id='disabled'");
  await setup.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
    ('switcher',$1,'owner'),('switcher',$2,'admin'),('member',$1,'member'),('foreign',$1,'admin'),('revoked',$1,'admin'),('disabled',$1,'owner')`,[A,B]);
  await setup.query("INSERT INTO plans(name,display_name,description,monthly_price,max_contacts_per_campaign) VALUES('free','Free','Fixture',0,3) ON CONFLICT(name) DO UPDATE SET max_contacts_per_campaign=3");
  await setup.query(`INSERT INTO campaigns(id,user_id,company_id,name,total_contacts,deleted_at) VALUES
    ('ca','switcher',$1,'Alpha',1,null),('cb','switcher',$2,'Beta',1,null),('concurrent','switcher',$1,'Concurrent',0,null),
    ('rollback','switcher',$1,'Rollback',0,null),('foreign','foreign',$1,'Foreign actor',0,null),
    ('revoked','revoked',$1,'Revoked actor',0,null),('deleted','switcher',$1,'Deleted',0,now()),('no-scope','switcher',null,'No scope',0,null),
    ('mismatch','switcher',$1,'Mismatch',1,null),('paid-a','switcher',$1,'Paid A',0,null),('free-b','switcher',$2,'Free B',0,null),('ambiguous','switcher',$1,'Ambiguous cap',0,null),('expires','switcher',$1,'Expiry while blocked',0,null),('subscription-expires','switcher',$1,'Subscription expiry while blocked',0,null),('csv-formats','switcher',$1,'CSV formats',0,null)`,[A,B]);
  await setup.query(`INSERT INTO contacts(id,campaign_id,company_id,first_name,phone) VALUES
    ('a','ca',$1,'Alpha','0412345678'),('b','cb',$2,'Beta','0412345678'),('wrong','mismatch',$2,'Wrong company','0412345678'),
    ('right','mismatch',$1,'Right company','0412345678')`,[A,B]);
  // All route-pool sessions use a deliberately non-UTC zone. Stored subscription
  // timestamps are UTC without time zone; this must not move either bound.
  const routeUrl=new URL(scratch.url);routeUrl.searchParams.set("options","-c timezone=Pacific/Kiritimati");
  process.env.DATABASE_URL=routeUrl.toString();delete process.env.AUTH_DATABASE_URL;process.env.NODE_ENV="test";
  process.env.JWT_SECRET="disposable-native-campaign-contact-secret";
  ({pool,authPool}=await import("../../../server/db.ts"));
  assert.equal((await pool.query("SHOW TimeZone")).rows[0].TimeZone,"Pacific/Kiritimati");
  const {generateShortAccessToken,authenticateToken}=await import("../../../server/middleware/auth.ts");
  const {preserveNativeContactsAuth}=await import("../../../server/plugins/team-management-adapter.ts");
  const {createCampaignContactRoutes}=await import("../../../server/routes/campaign-contacts-routes.ts");
  const {contactUploadService}=await import("../../../server/services/contact-upload-service.ts");
  const {storage}=await import("../../../server/storage.ts");
  const token=(id,co)=>generateShortAccessToken(id,"admin",co);
  const owner=token("switcher",A),switched=token("switcher",B),member=token("member",A),revoked=token("revoked",A);
  let pluginCalls=0,parseCalls=0,revokeOnRead=false,holdExpiryOnRead=null;
  const app=express();
  app.use("/api",preserveNativeContactsAuth((req,_res,next)=>{
    pluginCalls++;req.headers.authorization="Bearer "+owner;req.teamMember={userId:"switcher"};next();
  }));
  app.use((req,_res,next)=>{if(req.headers["x-fixture-legacy"]==="yes")req.teamMember={userId:"switcher"};next();});
  const service={
    readFileContent:async file=>{
      if(revokeOnRead){revokeOnRead=false;await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);}
      if(holdExpiryOnRead){
        const lockTarget=holdExpiryOnRead;holdExpiryOnRead=null;
        expiryBlocker=new pg.Client({connectionString:scratch.url});await expiryBlocker.connect();
        await expiryBlocker.query("BEGIN");
        if(lockTarget==="campaign")await expiryBlocker.query("SELECT id FROM campaigns WHERE id='expires' FOR UPDATE");
        else await expiryBlocker.query("SELECT id FROM user_subscriptions WHERE id='paid-a-sub' FOR UPDATE");
      }
      return contactUploadService.readFileContent(file);
    },
    parseScopedContactsFromCSV:(csv,id)=>{parseCalls++;return contactUploadService.parseScopedContactsFromCSV(csv,id);}
  };
  app.use(createCampaignContactRoutes({storage,authenticateToken,authenticateHybrid:authenticateToken,campaignExecutor:{},contactUploadService:service}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));s.once("error",reject);});
  const base="http://127.0.0.1:"+server.address().port+"/api/campaigns/";
  async function read(id,auth,status=200,extra={}){
    const response=await fetch(base+id+"/contacts",{headers:{...(auth?{authorization:"Bearer "+auth}:{}),...extra}});
    const body=await response.json();assert.equal(response.status,status,JSON.stringify(body));
    if(status===200)assert.equal(response.headers.get("cache-control"),"private, no-store");
    return body;
  }
  async function upload(id,auth,csv,status,mime="text/csv",extra={}){
    const form=new FormData();form.append("file",new Blob([csv],{type:mime}),"fixture.csv");
    const response=await fetch(base+id+"/contacts/upload",{method:"POST",headers:{...(auth?{authorization:"Bearer "+auth}:{}),...extra},body:form});
    const body=await response.json();if(status!==undefined)assert.equal(response.status,status,JSON.stringify(body));
    return {status:response.status,body};
  }
  const csv="first_name,phone\nOne,0412345678\nTwo,0412345679\n";
  assert.deepEqual((await read("ca",owner)).map(r=>r.id),["a"]);
  assert.deepEqual((await read("cb",switched)).map(r=>r.id),["b"]);
  assert.deepEqual((await read("mismatch",owner)).map(r=>r.id),["right"]);
  await read("cb",owner,404);await read("ca",switched,404);await read("foreign",owner,404);
  await read("deleted",owner,404);await read("no-scope",owner,404);await read("ca",member,403);await read("ca",null,401);
  await read("ca","opaque-team-token",403);await read("ca",token("disabled",A),403);await read("ca",owner,403,{"x-fixture-legacy":"yes"});
  await upload("cb",owner,csv,404);await upload("ca",switched,csv,404);await upload("foreign",owner,csv,404);
  await upload("ca",member,csv,403);await upload("ca","opaque-team-token",csv,403);await upload("ca",owner,csv,403,"text/csv",{"x-fixture-legacy":"yes"});
  assert.equal(parseCalls,0);assert.equal(pluginCalls,0);
  await upload("ca",owner,csv,400,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  // Stream one byte past the actual production 80 MiB file cap, without
  // allocating the whole test payload in memory or invoking the parser.
  const boundary="native-contact-fixture-boundary";
  const beforeOversize=parseCalls;
  async function* oversized(){
    yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="oversized.csv"\r\nContent-Type: text/csv\r\n\r\n`);
    const block=Buffer.alloc(1024*1024,65);
    for(let i=0;i<80;i++)yield block;
    yield Buffer.from("X");
    yield Buffer.from(`\r\n--${boundary}--\r\n`);
  }
  const refused=await fetch(base+"rollback/contacts/upload",{method:"POST",headers:{authorization:"Bearer "+owner,"content-type":"multipart/form-data; boundary="+boundary},body:oversized(),duplex:"half"});
  assert.equal(refused.status,413);await refused.json();assert.equal(parseCalls,beforeOversize);
  await upload("ca",owner,"first_name,phone\nHi,0412345678\u0000",400);
  await upload("rollback",owner,'first_name,phone\n"Unclosed,0412345678',400);
  await upload("rollback",owner,"first_name,phone\nToo,many,fields\n",400);
  await upload("rollback",owner,"first_name,phone,phone\nDuplicate,0412345678,0412345679\n",400);
  await upload("rollback",owner,"name,unrelated\nNo phone,foo\n",400);
  await upload("rollback",owner,"first_name,phone\n"+"Row,0412345678\n".repeat(100001),400);
  const extraForm=new FormData();extraForm.append("file",new Blob([csv],{type:"text/csv"}),"fixture.csv");extraForm.append("extra","blocked");
  const extraResponse=await fetch(base+"rollback/contacts/upload",{method:"POST",headers:{authorization:"Bearer "+owner},body:extraForm});assert.equal(extraResponse.status,400);await extraResponse.json();
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='rollback'")).rows[0].n,0);
  await upload("mismatch",owner,csv,409);
  const race=await Promise.all([upload("concurrent",owner,csv),upload("concurrent",owner,csv)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,403]);
  const success=race.find(r=>r.status===200).body;assert.equal(success.inserted,2);assert.equal(success.failed,0);assert.ok(success.contacts.every(row=>row.companyId===A&&row.campaignId==="concurrent"));
  assert.equal((await setup.query("SELECT total_contacts FROM campaigns WHERE id='concurrent'")).rows[0].total_contacts,2);
  const invalid=await upload("concurrent",owner,"first_name,phone\nInvalid,12\n",200);assert.equal(invalid.body.skippedInvalid,1);assert.equal(invalid.body.inserted,0);
  await upload("concurrent",owner,"first_name,phone\nFinal,0412345680\n",200);
  const count=await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='concurrent'");assert.equal(count.rows[0].n,3);
  const semi=await upload("csv-formats",owner,"first_name;phone\nSemicolon;0412345678\n",200);assert.equal(semi.body.inserted,1);
  const single=await upload("csv-formats",owner,"phone\n0412345679\n",200);assert.equal(single.body.inserted,1);
  // Same account's global paid plan must not extend the other company's cap.
  await setup.query("INSERT INTO plans(name,display_name,description,monthly_price,max_contacts_per_campaign) VALUES('fixture-paid','Paid','Fixture',99,5)");
  await setup.query("UPDATE users SET plan_type='fixture-paid' WHERE id='switcher'");
  await setup.query("INSERT INTO user_subscriptions(id,user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'paid-a-sub','switcher',$1,id,'active',(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes',(clock_timestamp() AT TIME ZONE 'UTC')+interval '5 minutes' FROM plans WHERE name='fixture-paid'",[A]);
  const four="first_name,phone\n"+"Four,0412345678\n".repeat(4);
  const paid=await upload("paid-a",owner,four,200);assert.equal(paid.body.inserted,4);
  const free=await upload("free-b",switched,four,403);assert.equal(free.body.maxContacts,3);
  await upload("free-b",switched,"first_name,phone\n"+"Three,0412345678\n".repeat(3),200);
  await setup.query("INSERT INTO user_subscriptions(id,user_id,company_id,plan_id,status,current_period_start,current_period_end) SELECT 'ambiguous-a-sub','switcher',$1,id,'active',(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes',(clock_timestamp() AT TIME ZONE 'UTC')+interval '5 minutes' FROM plans WHERE name='fixture-paid'",[A]);
  const ambiguous=await upload("ambiguous",owner,four,403);assert.equal(ambiguous.body.maxContacts,3);
  await setup.query("DELETE FROM user_subscriptions WHERE id='ambiguous-a-sub'");
  // The request's final transaction starts while paid, then waits on a real
  // campaign row lock. The grant expires during the wait; the current-time
  // check must fall back to Free rather than the transaction-start clock.
  holdExpiryOnRead="campaign";
  const expiryAttempt=upload("expires",owner,four);
  try{
    let waiting=null;
    for(let i=0;i<100;i++){
      waiting=(await setup.query(`SELECT xact_start FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query ILIKE '%"campaigns"%' AND query ILIKE '%for update%' LIMIT 1`)).rows[0];
      if(waiting)break;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.ok(waiting,"final route transaction must actually wait on the campaign row");
    const bound=(await setup.query(`UPDATE user_subscriptions
      SET current_period_end=(clock_timestamp() AT TIME ZONE 'UTC')+interval '500 milliseconds'
      WHERE id='paid-a-sub' RETURNING current_period_end AT TIME ZONE 'UTC' AS expiry`)).rows[0].expiry;
    assert.ok(waiting.xact_start<bound,"transaction started before the actual grant expiry");
    await setup.query("SELECT pg_sleep(0.7)");
    assert.equal((await setup.query("SELECT clock_timestamp()>=$1::timestamptz AS expired",[bound])).rows[0].expired,true);
  }finally{
    if(expiryBlocker){await expiryBlocker.query("ROLLBACK");await expiryBlocker.end();expiryBlocker=null;}
  }
  const expired=await expiryAttempt;assert.equal(expired.status,403);assert.equal(expired.body.maxContacts,3);
  assert.equal((await setup.query("SELECT total_contacts FROM campaigns WHERE id='expires'")).rows[0].total_contacts,0);
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='expires'")).rows[0].n,0);
  // Also block only the qualifying subscription row. Its WHERE predicate
  // can be evaluated while current, before the SELECT FOR SHARE waits. Hold
  // without modifying it until after expiry, proving the post-lock recheck.
  const subscriptionBound=(await setup.query(`UPDATE user_subscriptions
    SET current_period_end=(clock_timestamp() AT TIME ZONE 'UTC')+interval '3 seconds'
    WHERE id='paid-a-sub' RETURNING current_period_end AT TIME ZONE 'UTC' AS expiry`)).rows[0].expiry;
  holdExpiryOnRead="subscription";
  const subscriptionAttempt=upload("subscription-expires",owner,four);
  try{
    let waiting=null;
    for(let i=0;i<100;i++){
      waiting=(await setup.query(`SELECT xact_start FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query ILIKE '%user_subscriptions%' AND query ILIKE '%for share%' LIMIT 1`)).rows[0];
      if(waiting)break;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.ok(waiting,"final route paid query must actually wait on the subscription row");
    assert.ok(waiting.xact_start<subscriptionBound);
    assert.equal((await setup.query("SELECT clock_timestamp()<$1::timestamptz AS current",[subscriptionBound])).rows[0].current,true,
      "the subscription must still be current while the query is blocked");
    await setup.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM $1::timestamptz-clock_timestamp()))+0.1)",[subscriptionBound]);
    assert.equal((await setup.query("SELECT clock_timestamp()>=$1::timestamptz AS expired",[subscriptionBound])).rows[0].expired,true);
  }finally{
    if(expiryBlocker){await expiryBlocker.query("ROLLBACK");await expiryBlocker.end();expiryBlocker=null;}
  }
  const subscriptionExpired=await subscriptionAttempt;assert.equal(subscriptionExpired.status,403);assert.equal(subscriptionExpired.body.maxContacts,3);
  assert.equal((await setup.query("SELECT total_contacts FROM campaigns WHERE id='subscription-expires'")).rows[0].total_contacts,0);
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='subscription-expires'")).rows[0].n,0);
  await setup.query("DELETE FROM user_subscriptions WHERE id='paid-a-sub'");
  // Initial scope check succeeded but the membership is revoked during file
  // reading, before the final transaction. The locked recheck must refuse.
  revokeOnRead=true;await upload("revoked",revoked,csv,403);
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='revoked'")).rows[0].n,0);
  // Fail the second batch after 500 successful rows inside the transaction.
  await setup.query("UPDATE plans SET max_contacts_per_campaign=1000 WHERE name='free'");
  await setup.query(`CREATE FUNCTION public.fixture_reject_contact() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.first_name='Reject' THEN RAISE EXCEPTION 'fixture second batch rejection';END IF;RETURN NEW;END $$;
    CREATE TRIGGER fixture_reject_contact BEFORE INSERT ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_contact();`);
  const large="first_name,phone\n"+Array.from({length:500},(_,i)=>"Valid"+i+",0412345678\n").join("")+"Reject,0412345678\n";
  await upload("rollback",owner,large,500);
  assert.equal((await setup.query("SELECT count(*)::int n FROM contacts WHERE campaign_id='rollback'")).rows[0].n,0);
  assert.equal((await setup.query("SELECT total_contacts FROM campaigns WHERE id='rollback'")).rows[0].total_contacts,0);
  assert.equal(pluginCalls,0);
  console.log("NATIVE_CAMPAIGN_CONTACTS_HTTP_ACCEPTANCE_OK");
}finally{
  if(expiryBlocker){await expiryBlocker.query("ROLLBACK");await expiryBlocker.end();}
  if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if(authPool&&authPool!==pool)await authPool.end();if(pool)await pool.end();
  await setup.end();await scratch.drop();
}
