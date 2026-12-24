import assert from "node:assert/strict";
import express from "express";
import { readMigration } from "./tenancy-migration-chain.mjs";
import { registerCompanyByokKeyRoutes, COMPANY_BYOK_KEY_PATH } from "../../../server/routes/core/company-byok-key-routes.ts";
import { createCompanyAiBudgetStore } from "../../../server/workforce/runtime/company-ai-budget.ts";
import { readEnabledByokKey, COMMERCIAL_OPENAI_CONNECTOR as connector } from "../../../server/workforce/runtime/company-byok-key.ts";

const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const key1="test-only-synthetic-key-one",key2="test-only-synthetic-key-two";
const env={CHATBOT_SECRET_KEY:Buffer.alloc(32,11).toString("base64")};

export async function companyByokHttpScenario(db,pool,exec=(sql)=>db.query(sql)) {
  await exec(`CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
    CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL REFERENCES companies(id),role text NOT NULL,PRIMARY KEY(user_id,company_id));
    CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL,features jsonb);
    CREATE TABLE user_subscriptions(id varchar PRIMARY KEY,user_id varchar,company_id uuid,plan_id varchar,status text,current_period_start timestamp,current_period_end timestamp);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());
    GRANT USAGE ON SCHEMA public TO desk_app;`);
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('owner-b')");
  await db.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('owner-b',$2,'owner')",[A,B]);
  for (const migration of ["0034_connectors","0044a_audit_company_scope","0050_business_api_authority","0077_company_ai_monthly_budget"]) await exec(readMigration(migration));
  const cap=createCompanyAiBudgetStore(pool);
  const app=express();app.use(express.json());
  registerCompanyByokKeyRoutes(app,{pool,env,authenticate:(req,res,next)=>{
    const actor=req.get("x-test-actor"),companyId=req.get("x-test-company");if(!actor)return res.sendStatus(401);
    req.userId=actor;req.user={id:actor,companyId,role:"admin"};next();
  }});
  const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
  const call=async(method,actor,company,body)=>{
    const response=await fetch(`http://127.0.0.1:${server.address().port}${COMPANY_BYOK_KEY_PATH}`,{
      method,headers:{"content-type":"application/json","x-test-company":company,"x-test-actor":actor},
      body:body===undefined?undefined:JSON.stringify(body),
    });
    const raw=await response.text();
    assert.ok(!raw.includes(key1)&&!raw.includes(key2),"response must never expose a credential");
    return {code:response.status,cache:response.headers.get("cache-control"),data:JSON.parse(raw)};
  };
  const mutate=(action,revision,key)=>call("PUT","owner-a",A,{action,expectedRevision:revision,...(key===undefined?{}:{key})});
  const expected=(stored,enabled,revision)=>({code:200,cache:"no-store",data:{companyId:A,actorId:"owner-a",status:{stored,enabled,revision}}});
  try{
    assert.deepEqual(await call("GET","owner-a",A),expected(false,false,null));
    assert.equal((await call("GET","owner-b",A)).code,403);
    assert.equal((await call("PUT","admin-a",A,{action:"store",expectedRevision:null,key:key1})).code,403);
    assert.equal((await call("PUT","owner-a",A,{action:"store",expectedRevision:null,key:key1,companyId:B})).code,400);
    assert.deepEqual(await mutate("store",null,key1),expected(true,false,1));
    assert.equal(await readEnabledByokKey(pool,A,env),null,"storage is not activation");
    const saved=(await db.query("SELECT sealed,key_version FROM public.connector_credentials WHERE company_id=$1 AND connector_id=$2",[A,connector])).rows;
    assert.equal(saved.length,1);assert.equal(saved[0].key_version,"v1");assert.ok(!saved[0].sealed.includes(key1));
    assert.equal((await mutate("enable",1)).data.error,"entitlement_required");
    const grant={titan_zero_commercial:{catalogue_version:"2026-12-19",tier:"assistant",funding:"byok",origin:"native",currency:"AUD"}};
    await db.query("INSERT INTO plans VALUES('paid','assistant',1,null,true,$1)",[grant]);
    await db.query("INSERT INTO user_subscriptions VALUES('s','owner-a',$1,'paid','active',now()-interval '1 day',now()+interval '1 day')",[A]);
    assert.equal((await mutate("enable",1)).data.error,"budget_required");
    await cap.set(A,"owner-a",{companyMonthlyTokens:1000,companyMonthlyAudMicros:null,expectedRevision:null});
    assert.equal((await mutate("enable",1)).data.error,"budget_required","token-only settings cannot enable hosted AI");
    await cap.set(A,"owner-a",{companyMonthlyTokens:1000,companyMonthlyAudMicros:1000000,expectedRevision:1});
    assert.deepEqual(await mutate("enable",1),expected(true,true,2));
    assert.equal(await readEnabledByokKey(pool,A,env),key1);
    assert.equal(await readEnabledByokKey(pool,B,env),null);
    assert.equal((await mutate("store",1,key2)).code,409,"stale save refused");
    // Audit failure rolls back credential, revision and enabled state atomically.
    await db.query("REVOKE INSERT ON public.audit_logs FROM desk_app");
    assert.equal((await mutate("store",2,key2)).code,503);
    await db.query("GRANT INSERT ON public.audit_logs TO desk_app");
    assert.deepEqual(await call("GET","owner-a",A),expected(true,true,2));
    assert.equal(await readEnabledByokKey(pool,A,env),key1);
    assert.deepEqual(await mutate("store",2,key2),expected(true,false,3));
    assert.equal(await readEnabledByokKey(pool,A,env),null,"rotation requires explicit enable");
    assert.deepEqual(await mutate("enable",3),expected(true,true,4));
    assert.equal(await readEnabledByokKey(pool,A,env),key2);
    assert.deepEqual(await mutate("disable",4),expected(true,false,5));
    assert.equal(await readEnabledByokKey(pool,A,env),null);
    await db.query("UPDATE plans SET features=jsonb_set(features,'{titan_zero_commercial,funding}','\"managed\"') WHERE id='paid'");
    assert.equal((await mutate("enable",5)).data.error,"entitlement_required");
    assert.deepEqual(await mutate("remove",5),expected(false,false,6));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM public.connector_credentials WHERE company_id=$1",[A])).rows[0].n,0);
    const audit=(await db.query("SELECT action,metadata FROM public.audit_logs WHERE action LIKE 'ai.byok.%' ORDER BY (metadata->>'revision')::int")).rows;
    assert.deepEqual(audit.map(row=>row.action),["ai.byok.store","ai.byok.enable","ai.byok.store","ai.byok.enable","ai.byok.disable","ai.byok.remove"]);
    assert.ok(!JSON.stringify(audit).includes(key1)&&!JSON.stringify(audit).includes(key2)&&!JSON.stringify(audit).includes(saved[0].sealed));
    await db.query("UPDATE user_company_memberships SET role='member' WHERE user_id='owner-a'");
    assert.equal((await call("GET","owner-a",A)).code,403);
    assert.equal((await mutate("store",6,key1)).code,403);
    return {observations:28,mutations:6,providerCalls:0};
  }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
}
