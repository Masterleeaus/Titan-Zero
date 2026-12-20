import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeAutonomyEvidence,qualifySupervision,conditionalOutputNotice,CONDITIONAL_AI_NOTICE} from '../../server/modules/approvals/earned-autonomy.ts';
const scope={companyId:'company-a',domain:'quotes',action:'draft',risk:'low',policyRevision:'v1'};
const start='2026-11-19T00:00:00Z',day29=new Date('2026-12-18T23:59:59Z'),day30=new Date('2026-12-19T00:00:00Z');
const record=(i,changes={})=>({scope,outputId:'output-'+i,outputVersion:'v1',observedAt:start,verifiedAt:start,verdict:'correct',verifier:'authorized_staff',final:true,supervised:true,...changes});
const records=n=>Array.from({length:n},(_,i)=>record(i));
test('20 same-day outcomes plus 30 days inactive are advisory evidence only, never supervision qualification',()=>{
 assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',records(19),day30).evidenceThresholdsMet,false);
 assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',records(20),day29).elapsedSpanDays,29);
 assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',records(20),day29).evidenceThresholdsMet,false);
 const result=summarizeAutonomyEvidence(scope,'non_transfer',records(20),day30);
 assert.equal(result.evidenceThresholdsMet,true);assert.equal(result.correctOutputs,20);assert.equal(result.elapsedSpanDays,30);
 assert.equal(result.supervisionIntervalRequired,true);assert.equal(result.grantReady,false);
 // Output timestamps alone cannot distinguish continuous work from paused/restarted supervision.
 for(const intervalState of ['paused','restarted','not_recorded']){
  assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',records(20),day30).grantReady,false,intervalState);
 }
 assert.equal(Object.hasOwn(result,'allowed'),false);
});
test('unconfirmed, model-verified, draft, incorrect and non-supervised outputs do not count',()=>{
 const a=[...records(19),record(20,{verifier:'model'}),record(21,{final:false}),record(22,{verdict:'unconfirmed'}),record(23,{verdict:'incorrect'}),record(24,{supervised:false})];
 const result=summarizeAutonomyEvidence(scope,'non_transfer',a,day30);
 assert.equal(result.correctOutputs,19);assert.equal(result.incorrectOutputs,1);assert.equal(result.unresolvedOutputs,4);assert.equal(result.evidenceThresholdsMet,false);
});
test('duplicates, cross-company/domain/action/risk/revision and future observations fail closed',()=>{
 for(const extra of [record(0,{outputVersion:'v2'}),record(21,{scope:{...scope,companyId:'other'}}),record(21,{scope:{...scope,domain:'finance'}}),record(21,{scope:{...scope,action:'send'}}),record(21,{scope:{...scope,risk:'high'}}),record(21,{scope:{...scope,policyRevision:'v2'}}),record(21,{observedAt:'2026-12-20T00:00:00Z'})]){
  assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',[...records(20),extra],day30).reason,'invalid_evidence');
 }
});
test('revocation or dispute stops advisory evidence; outgoing transfer never earns autonomy',()=>{
 for(const verdict of ['revoked','disputed'])assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',[...records(20),record(21,{verdict})],day30).reason,'unresolved_evidence');
 assert.equal(summarizeAutonomyEvidence(scope,'outgoing_transfer',records(1000),day30).reason,'outgoing_transfer_excluded');
 assert.equal(summarizeAutonomyEvidence(scope,'unknown',records(1000),day30).evidenceThresholdsMet,false);
});
test('conditional notice is independent of autonomy level and verification history',()=>{
 assert.equal(conditionalOutputNotice(true,true),CONDITIONAL_AI_NOTICE);
 assert.equal(conditionalOutputNotice(false,true),null);
 assert.equal(conditionalOutputNotice(true,false),null);
});

test('noncanonical calendar timestamps cannot inflate observed days or verified counts',()=>{
 for(const observedAt of ['2026-10-31T24:00:00Z','2026-10-32T00:00:00Z','2026-11-00T00:00:00Z','2026-09-31T00:00:00Z']){
  assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',[...records(19),record(20,{observedAt})],day30).reason,'invalid_evidence');
 }
 const unconfirmed=summarizeAutonomyEvidence(scope,'non_transfer',[...records(19),record(20,{observedAt:'2026-10-01T00:00:00Z',verifiedAt:'2026-11-31T00:00:00Z'})],day30);
 assert.equal(unconfirmed.correctOutputs,19);
 assert.equal(unconfirmed.evidenceThresholdsMet,false);
 const valid=records(20).map(r=>({...r,observedAt:'2026-11-19T00:00:00.000Z',verifiedAt:'2026-11-19T00:00:00.000Z'}));
 assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',valid,day30).evidenceThresholdsMet,true);
});

const epoch={scope,id:'epoch-1',status:'active',startedAt:start,observedThrough:day30.toISOString()};
const bound=n=>records(n).map(e=>({...e,supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent-a',verifierId:'owner-a',sourceReceiptId:'receipt-'+e.outputId}));
test('supervision qualification requires 20 independently evidenced outcomes and 30 observed days',()=>{
 assert.equal(qualifySupervision(scope,'non_transfer',bound(19),epoch,day30).qualifiedForOwnerReview,false);
 assert.equal(qualifySupervision(scope,'non_transfer',bound(20),{...epoch,observedThrough:day29.toISOString()},day30).reason,'insufficient_observed_days');
 assert.equal(qualifySupervision(scope,'non_transfer',bound(20),epoch,day30).qualifiedForOwnerReview,true);
 assert.equal(Object.hasOwn(qualifySupervision(scope,'non_transfer',bound(20),epoch,day30),'allowed'),false);
});
test('interruption, foreign epoch and legacy evidence cannot carry earned trust forward',()=>{
 for(const status of ['paused','ended','revoked'])assert.equal(qualifySupervision(scope,'non_transfer',bound(20),{...epoch,status},day30).reason,'interrupted');
 assert.equal(qualifySupervision(scope,'non_transfer',bound(20),{...epoch,id:'epoch-2'},day30).correctOutputs,0);
 assert.equal(qualifySupervision(scope,'non_transfer',records(20),epoch,day30).qualifiedForOwnerReview,false);
 assert.equal(qualifySupervision(scope,'non_transfer',bound(20),{...epoch,scope:{...scope,companyId:'other'}},day30).reason,'missing_or_invalid_epoch');
 assert.equal(qualifySupervision(scope,'non_transfer',bound(20),null,day30).reason,'missing_or_invalid_epoch');
});
test('self-verification, missing receipts, repeated receipts and disputed evidence cannot qualify',()=>{
 const a=bound(20);
 for(const changes of [{verifierId:'agent-a'},{sourceReceiptId:undefined},{sourceReceiptId:a[0].sourceReceiptId},{verdict:'disputed'},{verifier:'model'},{final:false}]){
  assert.equal(qualifySupervision(scope,'non_transfer',[...a.slice(0,19),{...a[19],...changes}],epoch,day30).qualifiedForOwnerReview,false);
 }
 assert.equal(qualifySupervision(scope,'outgoing_transfer',a,epoch,day30).reason,'effect_excluded');
 assert.equal(qualifySupervision(scope,'unknown',a,epoch,day30).reason,'effect_excluded');
});

test('current epoch summary separates legacy history from qualified evidence',()=>{
 const history=records(20).map(e=>({...e,outputId:'legacy-'+e.outputId}));
 const result=qualifySupervision(scope,'non_transfer',[...history,...bound(19)],epoch,day30);
 assert.equal(result.qualifiedForOwnerReview,false);
 assert.equal(result.currentEpochSummary.correctOutputs,19);
 assert.equal(result.currentEpochSummary.totalOutputs,19);
 const qualified=qualifySupervision(scope,'non_transfer',[...history,...bound(20)],epoch,day30);
 assert.equal(qualified.currentEpochSummary.correctOutputs,20);
 assert.equal(qualified.qualifiedForOwnerReview,true);
 assert.equal(qualified.currentEpochSummary.grantReady,false);
});

test('verified role cannot turn unvalidated source evidence into earned credit',()=>{
 const a=bound(20);
 assert.equal(qualifySupervision(scope,'non_transfer',[...a.slice(0,19),{...a[19],sourceValidated:false}],epoch,day30).qualifiedForOwnerReview,false);
});
