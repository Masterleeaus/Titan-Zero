import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateOutcomeAssurance,buildAutonomyAssuranceReview} from '../../server/modules/approvals/earned-autonomy-assurance.ts';
import {qualifySupervision} from '../../server/modules/approvals/earned-autonomy.ts';
const scope={companyId:'a',domain:'jobs',action:'review',risk:'low',policyRevision:'p1'};
const from='2026-11-19T00:00:00Z',now=new Date('2026-12-19T00:00:00Z');
const epoch={scope,id:'epoch1',status:'active',startedAt:from,observedThrough:now.toISOString()};
const good={scope,outputId:'o1',outputVersion:'v1',observedAt:from,verifiedAt:from,verdict:'correct',verifier:'owner',final:true,supervised:true,
 supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent',verifierId:'owner',sourceReceiptId:'r1'};
test('assurance fails closed on missing provenance, self-verification, wrong scope and contradictions',()=>{
 assert.equal(evaluateOutcomeAssurance(scope,epoch.id,good,now).evidenceSupported,true);
 for(const [change,reason] of [
  [{sourceValidated:false},'source_unvalidated'],[{sourceReceiptId:null},'provenance_missing'],
  [{verifierId:'agent'},'self_verification'],[{scope:{...scope,companyId:'b'}},'scope_mismatch'],
  [{supervisionEpochId:'old'},'epoch_mismatch'],[{verdict:'disputed'},'verification_disputed'],
  [{verdict:'revoked'},'verification_revoked'],[{verdict:'incorrect'},'verification_incorrect'],
  [{verifier:'model'},'verification_unconfirmed'],[{verifiedAt:'2026-12-20T00:00:00Z'},'invalid_timestamps']
 ]){
  const a=evaluateOutcomeAssurance(scope,epoch.id,{...good,...change},now);
  assert.equal(a.evidenceSupported,false);assert.ok(a.reasons.includes(reason));assert.equal(a.authorityGranted,false);
 }
});
test('duplicated receipts and contradicted outcomes are visible; old history and score cannot grant authority',()=>{
 const rows=[good,{...good,outputId:'o2'},{...good,outputId:'o3',sourceReceiptId:'r3',verdict:'revoked'},
  {...good,outputId:'old',sourceReceiptId:'old-r',supervisionEpochId:'old'}];
 const q=qualifySupervision(scope,'non_transfer',rows,epoch,now);
 const review=buildAutonomyAssuranceReview(scope,epoch,rows,q,now);
 assert.equal(review.currentOutputs,3);assert.equal(review.sourceSupportedOutputs,0);
 assert.equal(review.reasonCounts.duplicate_receipt,2);assert.equal(review.contradictedOutputs,1);
 assert.equal(review.status,'contradicted');assert.equal(review.authorityGranted,false);
 assert.equal(review.calibrationStatus,'not_assessed');
});
