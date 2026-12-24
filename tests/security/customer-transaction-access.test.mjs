// Pure role/route denial checks. No database, customer records, provider or server mount.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CustomerTransactionAccessDenied, requireCustomerTransactionAccess, isNativeDeskCustomerPath, nativeDeskCustomerRequest } from "../../server/routes/core/customer-transaction-access.ts";

const COMPANY="11111111-1111-4111-8111-111111111111";
const client = rows => {
  const calls=[];
  return {calls,async query(sql,args){
    calls.push([sql,args]);assert.equal(sql,"SELECT public.business_actor_role($1,$2) AS role");
    assert.deepEqual(args,[COMPANY,"synthetic-actor"]);return {rows};
  }};
};
test("current transactional membership denies missing/revoked/downgraded or malformed role",async()=>{
  for(const roles of [[],[{role:null}],[{role:"revoked"}],[{role:"platform_admin"}],[{role:"owner"},{role:"owner"}]]) {
    const db=client(roles);
    await assert.rejects(requireCustomerTransactionAccess(db,COMPANY,"synthetic-actor",false),CustomerTransactionAccessDenied);
    assert.equal(db.calls.length,1);
  }
  const downgraded=client([{role:"member"}]);
  await assert.rejects(requireCustomerTransactionAccess(downgraded,COMPANY,"synthetic-actor",true),CustomerTransactionAccessDenied);
  const noActor=client([]);
  await assert.rejects(requireCustomerTransactionAccess(noActor,COMPANY,undefined,false),CustomerTransactionAccessDenied);
  assert.equal(noActor.calls.length,0);
});
test("existing member/manager policy stays intact, role-only query on same supplied fake client",async()=>{
  for(const role of ["owner","admin","member"]){
    const db=client([{role}]);await requireCustomerTransactionAccess(db,COMPANY,"synthetic-actor",false);
    assert.equal(db.calls.length,1);
  }
  for(const role of ["owner","admin"]){
    const db=client([{role}]);await requireCustomerTransactionAccess(db,COMPANY,"synthetic-actor",true);
    assert.equal(db.calls.length,1);
  }
});
test("exact route matcher excludes rebooking, care, site history and unrelated prefixes",()=>{
  for(const [method,path] of [
    ["GET","/desk/clients"],["HEAD","/api/desk/clients/id"],["POST","/api/desk/clients/"],
    ["GET","/api/desk/clients/id"],["PATCH","/api/desk/clients/id"],["DELETE","/api/desk/clients/id"],
    ["GET","/desk/clients/id/properties"],["POST","/desk/clients/id/properties"],
    ["PATCH","/desk/clients/id/properties/property"],["DELETE","/API/DESK/CLIENTS/id/PROPERTIES/property"],
  ])assert.ok(isNativeDeskCustomerPath(method,path),method+" "+path);
  for(const [method,path] of [
    ["GET","/desk/clients/id/rebooking-opportunities"],["GET","/desk/clients/id/jobs/id/care-assessment"],
    ["GET","/desk/properties/id/history"],["GET","/desk/clients-extra"],["GET","/desk/clients/id/properties/property"],
    ["POST","/desk/clients/id"],["PUT","/desk/clients/id"],["GET","/api/public/widget"],
  ])assert.equal(isNativeDeskCustomerPath(method,path),false,method+" "+path);
});
test("native request sets no-store and refuses injected legacy parent context before auth",()=>{
  let next=0;const headers={};let response;
  const res={setHeader:(k,v)=>headers[k]=v,status:status=>({json:body=>response={status,body}})};
  for(const ctx of [{isTeamMember:true},{teamMember:{userId:"parent"}},{adminTeamMember:{id:"parent"}}]){
    nativeDeskCustomerRequest({method:"GET",path:"/api/desk/clients",...ctx},res,()=>next++);
    assert.equal(response.status,403);assert.equal(headers["Cache-Control"],"no-store");assert.equal(next,0);
  }
  nativeDeskCustomerRequest({method:"GET",path:"/api/desk/clients",isTeamMember:false},res,()=>next++);
  assert.equal(next,1);
  const unrelatedHeaders={};
  nativeDeskCustomerRequest({method:"GET",path:"/api/desk/clients/id/rebooking-opportunities",isTeamMember:true},
    {setHeader:(key,value)=>unrelatedHeaders[key]=value},()=>next++);
  assert.equal(next,2);assert.deepEqual(unrelatedHeaders,{});
});
test("all nine exact record callbacks start with role lock and map typed denial to 403, not business SQL",()=>{
  const read=p=>readFileSync(new URL(p,import.meta.url),"utf8");
  const source=read("../../server/routes/core/client-routes.ts");
  const routes=[...source.matchAll(/app\.(get|post|patch|delete)\("([^"]+)", authenticateToken, (requireMember|requireManager), async/g)];
  assert.equal(routes.length,10);
  for(const [i,m] of routes.entries()){
    if(m[2].endsWith("/rebooking-opportunities"))continue;
    const segment=source.slice(m.index,routes[i+1]?.index??source.length);
    assert.match(segment,new RegExp("withTenant\\(pool, companyId, async \\(client\\) => \\{\\s*await requireCustomerTransactionAccess\\(client, companyId, req\\.userId, "+(m[1]==="delete")+"\\);"),m[2]);
    assert.match(segment,/error instanceof CustomerTransactionAccessDenied\) return res\.status\(403\)/);
  }
  const adapter=read("../../server/plugins/team-management-adapter.ts");
  assert.match(adapter,/isNativeDeskCustomerPath\(req\.method,req\.path\)\) return next\(\)/);
  assert.match(source,/app\.use\(nativeDeskCustomerRequest\)/);
});
