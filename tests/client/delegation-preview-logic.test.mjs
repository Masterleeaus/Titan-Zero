import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDelegationPreview} from '../../client/src/pages/workforce/delegation-preview-logic.ts';
const companyId='11111111-1111-4111-8111-111111111111';
const duty={teamId:'sales',dutyId:'quiet-quote-follow-up',coordinatorRoleId:'sales-team-lead',specialistRoleId:'quote-follow-up',coordinatorAgentId:'lead',specialistAgentId:'worker',missingToolCount:0,blockers:[],staffingCandidate:true};
const body=(d=duty)=>({companyId,advisoryOnly:true,grantsAuthority:false,executionPermitted:false,duties:[d]});
test('delegation preview returns string or null identity and number or null missing count',()=>{
 const [row]=parseDelegationPreview(body(),companyId);
 assert.equal(row.coordinatorAgentId,'lead');assert.equal(row.specialistAgentId,'worker');assert.equal(row.missingToolCount,0);
 const [missing]=parseDelegationPreview(body({...duty,coordinatorAgentId:null,specialistAgentId:null,missingToolCount:null,blockers:['coordinator_missing','specialist_missing'],staffingCandidate:false}),companyId);
 assert.equal(missing.coordinatorAgentId,null);assert.equal(missing.specialistAgentId,null);assert.equal(missing.missingToolCount,null);
});
test('reject malformed identities rather than coercing objects into JSX',()=>{
 for(const field of ['coordinatorAgentId','specialistAgentId']){
  for(const bad of [undefined,{},[],42,true,'','   ','x'.repeat(256)]){
   assert.throws(()=>parseDelegationPreview(body({...duty,[field]:bad}),companyId),/Invalid delegation duty/);
  }
 }
 for(const bad of [undefined,{},'0',-1,1.5,Infinity]){
  assert.throws(()=>parseDelegationPreview(body({...duty,missingToolCount:bad}),companyId),/Invalid delegation duty/);
 }
});
test('reject inconsistent staffing, duplicate duties and authority or scope changes',()=>{
 for(const patch of [{grantsAuthority:true},{executionPermitted:true},{advisoryOnly:false},{companyId:'another'}]){
  assert.throws(()=>parseDelegationPreview({...body(),...patch},companyId),/Invalid delegation preview/);
 }
 assert.throws(()=>parseDelegationPreview(body({...duty,coordinatorAgentId:null}),companyId),/Invalid delegation duty/);
 assert.throws(()=>parseDelegationPreview({...body(),duties:[duty,duty]},companyId),/Duplicate delegation duty/);
 assert.throws(()=>parseDelegationPreview(body({...duty,blockers:['unknown'],staffingCandidate:false}),companyId),/Invalid delegation duty/);
});
