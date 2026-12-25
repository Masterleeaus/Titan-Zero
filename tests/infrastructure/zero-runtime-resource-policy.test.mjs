import { test } from "node:test";
import assert from "node:assert/strict";
import { admitResource } from "../../shared/zero-runtime/resource-policy.ts";
test("free local work requires neither provider nor hosted grant", () => {
  assert.equal(admitResource({plan:"free", resource:"local", funding:"none"}).allowed, true);
});
test("free hosted resources denied even if grants and budget are asserted", () => {
  for (const resource of ["hosted-compute","hosted-storage","hosted-ai","hosted-job"]) {
    assert.equal(admitResource({plan:"free",resource,funding:"titan",trustedHostedGrant:true,budgetReserved:true}).allowed,false);
  }
});
test("user provider requires consent, supported route and available allowance", () => {
  for (const funding of ["user-free-quota","user-subscription"]) {
    const r={plan:"free",resource:"user-provider",funding,providerAuthorized:true,userConsent:true,withinUserQuota:true};
    assert.equal(admitResource(r).allowed,true);
    for (const key of ["providerAuthorized","userConsent","withinUserQuota"]) assert.equal(admitResource({...r,[key]:false}).allowed,false);
  }
});
test("user paid API cannot silently fall back or exceed approved cap", () => {
  const r={plan:"free",resource:"user-provider",funding:"user-api",providerAuthorized:true,userConsent:true,withinUserQuota:true};
  assert.equal(admitResource(r).allowed,false);
  assert.equal(admitResource({...r,userSpendApproved:true}).allowed,true);
  assert.equal(admitResource({...r,funding:"titan",userSpendApproved:true}).allowed,false);
});
test("paid tier requires trusted grant and budget, unknown resources fail closed", () => {
  const r={plan:"team",resource:"hosted-job",funding:"titan",trustedHostedGrant:true,budgetReserved:true};
  assert.equal(admitResource(r).allowed,true);
  assert.equal(admitResource({...r,budgetReserved:false}).allowed,false);
  assert.equal(admitResource({...r,trustedHostedGrant:false}).allowed,false);
  assert.equal(admitResource({...r,resource:"unknown"}).allowed,false);
  assert.equal(admitResource({...r,plan:"unknown"}).allowed,false);
});

const plans=["free","plus","team","enterprise"];
const resources=["local","user-provider","hosted-compute","hosted-storage","hosted-ai","hosted-job"];
const fundings=["none","user-free-quota","user-subscription","user-api","titan"];
const flags={providerAuthorized:true,userConsent:true,withinUserQuota:true,userSpendApproved:true,trustedHostedGrant:true,budgetReserved:true};
test("every plan/resource/funding combination follows the pure contract",()=>{
 for(const plan of plans)for(const resource of resources)for(const funding of fundings){
  const allowed=resource==="local"?funding==="none":resource==="user-provider"?["user-free-quota","user-subscription","user-api"].includes(funding):plan!=="free"&&funding==="titan";
  assert.equal(admitResource({plan,resource,funding,...flags}).allowed,allowed);
 }
});
test("required flags reject absent, false and malformed values across supported routes",()=>{
 for(const plan of plans)for(const [resource,funding,required] of [
 ["user-provider","user-free-quota",["providerAuthorized","userConsent","withinUserQuota"]],
 ["user-provider","user-subscription",["providerAuthorized","userConsent","withinUserQuota"]],
 ["user-provider","user-api",["providerAuthorized","userConsent","withinUserQuota","userSpendApproved"]],
 ...resources.slice(2).map(resource=>[resource,"titan",["trustedHostedGrant","budgetReserved"]])
 ])for(const key of required)for(const bad of [false,undefined,null,0,1,"true","false",{},[]]) assert.equal(admitResource({plan,resource,funding,...flags,[key]:bad}).allowed,false);
});
test("malformed request shape and optional flag values deny rather than throw",()=>{
 for(const bad of [null,undefined,{},[],true,0,"free",{plan:"free",resource:"local",funding:"none",providerAuthorized:"false"}])assert.equal(admitResource(bad).allowed,false);
});
