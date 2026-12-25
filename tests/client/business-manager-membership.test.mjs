import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { workspaceActorId } from "../../client/src/lib/workspace-company-request.ts";
import { workspaceRole } from "../../client/src/lib/workspace-navigation.ts";
const read=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const source=read("client/src/hooks/useWorkspaceNavigation.ts");
const parser=source.match(/function verifiedCompanyList\([^]*?\r?\n\}/)?.[0];
const manager=source.match(/export function verifiedBusinessManager\([^]*?\r?\n\}/)?.[0];
assert.ok(parser&&manager);
const select=runInNewContext(stripTypeScriptTypes(parser+"\n"+manager.replace("export ",""))+"\nverifiedBusinessManager",{workspaceActorId,workspaceRole});
const company="11111111-1111-4111-8111-111111111111";
const otherCompany="22222222-2222-4222-8222-222222222222";
const actor="synthetic-owner";
const bearer=(companyId=company,userId=actor)=>"Bearer e30."+Buffer.from(JSON.stringify({companyId,userId})).toString("base64url")+".fixture";
const body=(role="owner",dashboardActorId=actor)=>({activeCompanyId:company,companies:[{id:company,role}],dashboardActorId});
test("route membership rejects malformed cache and stale actor/company, preserves verified owner/admin only",()=>{
 for(const value of [null,{}, {activeCompanyId:company,companies:null},{activeCompanyId:company,companies:[null]},{activeCompanyId:company,companies:[{id:otherCompany,role:"owner"}]}])assert.equal(select(value,bearer(),true).state,"unavailable");
 for(const role of ["owner","admin"]){const result=select(body(role),bearer(),true);assert.equal(result.state,"ready");assert.equal(result.companyId,company);assert.equal(result.actorId,actor);}
 for(const role of ["member","observer",null])assert.equal(select(body(role),bearer(),true).state,"denied");
 assert.equal(select(body(),bearer(),false).state,"denied");
 for(const header of [null,bearer(otherCompany),bearer(company,"another-actor")])assert.equal(select(body(),header,true).state,"changed");
 assert.equal(select(body("owner","stale"),bearer(),true).state,"changed");
});
test("both first setup destinations use independent verified gate and preserve mounted scopes while fetching",()=>{
 const hook=source.split("export function useBusinessManagerMembership")[1];
 assert.match(hook,/queryKey:\["\/api\/auth\/companies","business-manager"\]/);
 assert.match(hook,/const body=verifiedCompanyList\(raw\)/);
 assert.match(hook,/workspaceActorId\(AuthStorage\.getAuthHeader\(\),body\.activeCompanyId\)!==actorId/);
 assert.match(hook,/companies\.isPending\|\|!companies\.isFetchedAfterMount/);
 assert.doesNotMatch(hook,/companies\.isFetching/);
 for(const path of ["client/src/pages/BusinessServicesPage.tsx","client/src/pages/BusinessBookingsPage.tsx"]){
  const page=read(path);
  assert.match(page,/const \{membership,retry\}=useBusinessManagerMembership\(\)/);
  assert.match(page,/Company membership could not be verified/);
  assert.match(page,/if\(membership\.state!=="ready"\)return/);
  assert.match(page,/key=\{membership\.companyId\+":"\+membership\.actorId\}/);
  assert.doesNotMatch(page,/companies\.data\?\.companies\.find/);
 }
});
