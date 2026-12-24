import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { COMPANY_AI_BUDGET_PATH as path, registerCompanyAiBudgetRoutes } from "../../server/routes/core/company-ai-budget-routes.ts";
import { readFileSync } from "node:fs";

const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const change=(tokens=100,micros=null,revision=null)=>({companyMonthlyTokens:tokens,companyMonthlyAudMicros:micros,expectedRevision:revision});
const fail=code=>Object.assign(Error("private detail"),{code});
function fixture(){
 const rows=new Map(), calls=[];
 const pool={connect:async()=>{
  let company;
  return {release(){},async query(sql,args=[]){
   if(sql.includes("set_config")){company=args[1];return {rows:[]};}
   if(sql.includes("business_actor_role")){assert.equal(company,args[0]);return {rows:[{role:args[1]===`owner-${company}`?"owner":"admin"}]};}
   if(sql.includes("clock_timestamp()"))return {rows:[{day:"2026-12-23"}]};
   if(sql.includes("FROM public.workforce_model_budget")){assert.equal(company,args[0]);assert.deepEqual(args.slice(1),["2026-12-01","2026-12-23"]);return {rows:[{tokens:"70",aud_micros:"125",unknown_currency:"1",unobserved:"2",pending:"1"}]};}
   if(sql.includes("FROM public.company_ai_monthly_budgets")){assert.equal(company,args[0]);return {rows:rows.has(company)?[rows.get(company)]:[]};}
   if(sql.includes("set_company_ai_monthly_budget")){
    assert.equal(company,args[0]);calls.push(args);
    if(args[1]!==`owner-${company}`)throw fail("42501");
    if((rows.get(company)?.revision??null)!==args[4])throw fail("40001");
    const row={company_id:company,monthly_tokens:args[2]===null?null:String(args[2]),monthly_aud_micros:args[3]===null?null:String(args[3]),revision:(args[4]??0)+1};
    rows.set(company,row);return {rows:[row]};
   }
   return {rows:[]};
  }};
 }};
 return {pool,rows,calls};
}
async function mount(pool){
 const app=express();app.use(express.json());
 registerCompanyAiBudgetRoutes(app,{pool,authenticate:(req,res,next)=>{
  const raw=req.get("x-test-identity");if(!raw)return res.sendStatus(401);
  const {actor,company,otherActor}=JSON.parse(raw);
  req.userId=actor;req.user={id:otherActor??actor,companyId:company,role:"admin"};next();
 }});
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 const base=`http://127.0.0.1:${server.address().port}`;
 return {close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}),
  async call(method,identity,data,suffix=""){
   const res=await fetch(base+path+suffix,{method,headers:{"content-type":"application/json",...(identity?{"x-test-identity":JSON.stringify(identity)}:{})},body:data===undefined?undefined:JSON.stringify(data)});
   return {status:res.status,cache:res.headers.get("cache-control"),body:res.headers.get("content-type")?.includes("json")?await res.json():null};
  }};
}
const owner=company=>({actor:`owner-${company}`,company});

test("mounted routes use session ownership, strict inputs, optimistic revision, and isolated reads",async()=>{
 const f=fixture(),api=await mount(f.pool);
 try{
  assert.equal((await api.call("GET",null)).status,401);
  assert.equal((await api.call("GET",{actor:`owner-${A}`,company:A,otherActor:"different"})).status,401);
  assert.equal((await api.call("GET",{actor:`owner-${A}`})).status,403);
  assert.equal((await api.call("GET",{actor:"admin",company:A})).status,403);
  assert.equal((await api.call("PUT",{actor:"admin",company:A},change())).status,403);
  assert.equal((await api.call("PUT",owner(A),{...change(),companyId:B})).status,400);
  assert.equal((await api.call("GET",owner(A),undefined,`?companyId=${B}`)).status,400);
  for(const invalid of [change(null,null),change(0),change(1.7),change("100"),change(1,null,0),change(1,null,2147483647),{...change(),actorId:"forged"},[],{},null]) {
   assert.equal((await api.call("PUT",owner(A),invalid)).status,400);
  }
  const initial=await api.call("GET",owner(A));
  assert.deepEqual(initial,{status:200,cache:"no-store",body:{companyId:A,actorId:owner(A).actor,budget:null}});
  const created=await api.call("PUT",owner(A),change(100,500,null));
  assert.deepEqual(created.body,{companyId:A,actorId:owner(A).actor,budget:{companyMonthlyTokens:100,companyMonthlyAudMicros:500,revision:1}});
  assert.deepEqual((await api.call("GET",owner(B))).body,{companyId:B,actorId:owner(B).actor,budget:null});
  assert.equal((await api.call("PUT",owner(A),change(90,null,null))).status,409);
  const updated=await api.call("PUT",owner(A),change(80,null,1));
  assert.deepEqual(updated.body,{companyId:A,actorId:owner(A).actor,budget:{companyMonthlyTokens:80,revision:2}});
  assert.deepEqual(f.calls.map(c=>c[0]),[A,A,A,A]);
  assert.equal(f.rows.size,1);
 }finally{await api.close();}
});

test("database failure denies both reads and writes with no internal detail",async()=>{
 const api=await mount({connect:async()=>{throw Error("private db credential path");}});
 try{
  for(const method of ["GET","PUT"]){
   const res=await api.call(method,owner(A),method==="PUT"?change():undefined);
   assert.deepEqual(res,{status:503,cache:"no-store",body:{error:"budget_unavailable"}});
  }
 }finally{await api.close();}
});

test("native production registration mounts this exact budget route",()=>{
 const source=readFileSync(new URL("../../server/routes/core/workforce-comms-routes.ts",import.meta.url),"utf8");
 assert.match(source,/registerCompanyAiBudgetRoutes\(app, \{ pool, authenticate: authenticateToken as RequestHandler \}\)/);
});

test("owner-only usage snapshot is scoped, uncached and refuses query overrides",async()=>{
 const f=fixture(),api=await mount(f.pool);
 try{
  assert.equal((await api.call("GET",null,undefined,"/usage")).status,401);
  assert.equal((await api.call("GET",{actor:"admin",company:A},undefined,"/usage")).status,403);
  assert.equal((await api.call("GET",owner(A),undefined,"/usage?companyId="+B)).status,400);
  const usage=await api.call("GET",owner(A),undefined,"/usage");
  assert.deepEqual(usage,{status:200,cache:"no-store",body:{companyId:A,actorId:owner(A).actor,budget:null,day:"2026-12-23",accountedTokens:"70",accountedAudMicros:"125",unknownCurrencyAttempts:"1",unobservedAttempts:"2",pendingAttempts:"1"}});
  assert.equal((await api.call("GET",owner(B),undefined,"/usage")).body.companyId,B);
  assert.equal(f.calls.length,0);
 }finally{await api.close();}
});
