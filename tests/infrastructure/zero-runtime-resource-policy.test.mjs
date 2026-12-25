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
