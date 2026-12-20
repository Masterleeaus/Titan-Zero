import test from 'node:test';
import assert from 'node:assert/strict';
import {listEarnedAutonomyReviews} from '../../server/modules/approvals/earned-autonomy-review.ts';
const scope={companyId:'a',domain:'quotes',action:'draft',risk:'low',policyRevision:'v1'};
const time='2026-11-19T00:00:00Z';
const evidence=Array.from({length:20},(_,i)=>({scope,outputId:'o'+i,outputVersion:'v1',observedAt:time,verifiedAt:time,verdict:'correct',verifier:'owner',final:true,supervised:true}));
function deps(overrides={}) {return {currentOwner:async()=>true,candidates:async()=>[{scope,effect:'non_transfer'},{scope,effect:'non_transfer'},{scope:{...scope,companyId:'b'},effect:'non_transfer'},{scope:{...scope,domain:'finance'},effect:'outgoing_transfer'}],evidence:async()=>evidence,now:()=>new Date('2026-12-19T00:00:00Z'),...overrides};}
test('one advisory evidence review per exact scope, no grant readiness, transfer or foreign company',async()=>{
 const rows=await listEarnedAutonomyReviews(deps(),'a','owner');
 assert.equal(rows.length,1);assert.equal(rows[0].status,'advisory_evidence_review');assert.equal(rows[0].evidenceSummary.correctOutputs,20);
 assert.equal(rows[0].evidenceSummary.evidenceThresholdsMet,true);assert.equal(rows[0].supervisionIntervalRequired,true);assert.equal(rows[0].grantReady,false);
 assert.match(rows[0].evidenceDigest,/^[0-9a-f]{64}$/);assert.equal(Object.hasOwn(rows[0],'granted'),false);
});
test('no evidence query for non-owner; revoked owner receives no review',async()=>{
 assert.deepEqual(await listEarnedAutonomyReviews(deps({currentOwner:async()=>false,evidence:async()=>{throw Error('must not read');}}),'a','admin'),[]);
 let calls=0;assert.deepEqual(await listEarnedAutonomyReviews(deps({currentOwner:async()=>++calls===1}),'a','owner'),[]);
});
test('digest is order-independent and changes after correction; insufficient evidence never qualifies',async()=>{
 const [a]=await listEarnedAutonomyReviews(deps(),'a','owner');
 const [b]=await listEarnedAutonomyReviews(deps({evidence:async()=>[...evidence].reverse()}),'a','owner');
 assert.equal(a.evidenceDigest,b.evidenceDigest);
 assert.deepEqual(await listEarnedAutonomyReviews(deps({evidence:async()=>evidence.slice(1)}),'a','owner'),[]);
 const [c]=await listEarnedAutonomyReviews(deps({evidence:async()=>[...evidence,{...evidence[0],outputId:'incorrect',verdict:'incorrect'}]}),'a','owner');
 assert.notEqual(a.evidenceDigest,c.evidenceDigest);
});

test('conflicting outgoing or unknown effect classifications block a scope before evidence reads, independent of order',async()=>{
 for(const effect of ['outgoing_transfer','unknown']){
  const entries=[{scope,effect:'non_transfer'},{scope:{...scope,incidentalMetadata:'other-row'},effect}];
  for(const candidates of [entries,[...entries].reverse()]){
   let reads=0;
   assert.deepEqual(await listEarnedAutonomyReviews(deps({candidates:async()=>candidates,evidence:async()=>{reads++;return evidence;}}),'a','owner'),[]);
   assert.equal(reads,0);
  }
 }
});

test('review reads and presents only canonical policy scope fields',async()=>{
 let received;
 const rows=await listEarnedAutonomyReviews(deps({candidates:async()=>[{scope:{...scope,incidentalMetadata:'extra'},effect:'non_transfer'}],evidence:async s=>{received=s;return evidence;}}),'a','owner');
 assert.deepEqual(received,scope);
 assert.deepEqual(rows[0].scope,scope);
});

test('owner review consumes a durable epoch but remains non-authorizing even when qualified',async()=>{
 const epoch={scope,id:'epoch-1',status:'active',startedAt:time,observedThrough:'2026-12-19T00:00:00Z'};
 const bound=evidence.map(e=>({...e,supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent',verifierId:'owner',sourceReceiptId:'receipt-'+e.outputId}));
 const [row]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:bound,epoch})}),'a','owner');
 assert.equal(row.qualification.qualifiedForOwnerReview,true);
 assert.equal(row.grantReady,false);
 const [paused]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:bound,epoch:{...epoch,status:'paused'}})}),'a','owner');
 assert.equal(paused.qualification.qualifiedForOwnerReview,false);
 assert.equal(paused.grantReady,false);
 assert.notEqual(row.snapshotDigest,paused.snapshotDigest);
 assert.equal(row.evidenceDigest,paused.evidenceDigest);
 const [advanced]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:[...bound].reverse(),epoch:{...epoch,observedThrough:'2026-12-18T23:59:59Z'}})}),'a','owner');
 assert.notEqual(advanced.snapshotDigest,row.snapshotDigest);
 assert.equal(advanced.qualification.qualifiedForOwnerReview,false);
 const [same]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:[...bound].reverse(),epoch})}),'a','owner');
 assert.equal(same.snapshotDigest,row.snapshotDigest);
 const [legacy]=await listEarnedAutonomyReviews(deps(),'a','owner');
 assert.equal(legacy.qualification.reason,'missing_or_invalid_epoch');
});

test('fresh epoch qualification remains visible after historic revocation, with historic failure disclosed',async()=>{
 const epoch={scope,id:'new-epoch',status:'active',startedAt:time,observedThrough:'2026-12-19T00:00:00Z'};
 const bound=evidence.map(e=>({...e,supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent',verifierId:'owner',sourceReceiptId:'receipt-'+e.outputId}));
 const historic={...evidence[0],outputId:'old',supervisionEpochId:'old-epoch',verdict:'revoked'};
 const [row]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:[historic,...bound],epoch})}),'a','owner');
 assert.equal(row.evidenceSummary.reason,'unresolved_evidence');
 assert.equal(row.qualification.currentEpochSummary.correctOutputs,20);
 assert.equal(row.qualification.qualifiedForOwnerReview,true);
 assert.equal(row.grantReady,false);
});

test('owner review exposes independent assurance evidence and bounded diagnostic samples, not authority or fabricated calibration',async()=>{
 const epoch={scope,id:'e1',status:'active',startedAt:time,observedThrough:'2026-12-19T00:00:00Z'};
 const bound=evidence.map(e=>({...e,supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent',verifierId:'owner',sourceReceiptId:'r-'+e.outputId}));
 const bad={...bound[0],outputId:'bad',sourceReceiptId:'bad-r',sourceValidated:false,verifierId:'agent'};
 const [row]=await listEarnedAutonomyReviews(deps({snapshot:async()=>({evidence:[...bound,bad],epoch})}),'a','owner');
 assert.equal(row.assurance.status,'supported');
 assert.equal(row.assurance.sourceSupportedOutputs,20);
 assert.equal(row.assurance.currentOutputs,21);
 assert.equal(row.assurance.reasonCounts.source_unvalidated,1);
 assert.equal(row.assurance.reasonCounts.self_verification,1);
 assert.equal(row.assurance.examples[0].outputId,'bad');
 assert.equal(row.assurance.calibrationStatus,'not_assessed');
 assert.equal(row.assurance.authorityGranted,false);
 assert.equal(row.grantReady,false);
});
