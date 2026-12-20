import test from 'node:test';
import assert from 'node:assert/strict';
import {autonomySnapshotDigest} from '../../server/modules/approvals/earned-autonomy-review.ts';
import {buildReviewedGrant,assessReviewedGrant,createReviewedGrantService} from '../../server/modules/approvals/earned-autonomy-grants.ts';
const scope={companyId:'a',domain:'quotes',action:'draft',risk:'low',policyRevision:'p1'};
const from='2026-11-19T00:00:00Z',now=new Date('2026-12-19T00:00:00Z');
const epoch={scope,id:'epoch1',status:'active',startedAt:from,observedThrough:now.toISOString()};
const evidence=Array.from({length:20},(_,i)=>({scope,outputId:'o'+i,outputVersion:'v1',observedAt:from,verifiedAt:from,verdict:'correct',verifier:'owner',
 final:true,supervised:true,supervisionEpochId:epoch.id,sourceValidated:true,producerId:'agent',verifierId:'owner',sourceReceiptId:'r'+i}));
const snapshot={epoch,evidence};
const policy={scope,effect:'non_transfer',constraintsDigest:'a'.repeat(64),maxLevel:'auto',maxActions:5,latestExpiry:'2026-12-21T00:00:00Z'};
const decision={grantId:'grant1',expectedSnapshotDigest:autonomySnapshotDigest(scope,'non_transfer',evidence,epoch),expectedConstraintsDigest:policy.constraintsDigest,
 maxLevel:'auto',maxActions:3,expiresAt:'2026-12-20T00:00:00Z',confirmed:true};
test('owner decision is bounded by exact current evidence, effect and policy; no dispatch authority',()=>{
 const g=buildReviewedGrant(scope,'owner',snapshot,policy,decision,now);
 assert.equal(g.maxActions,3);assert.equal(g.status,'recorded');assert.equal(g.epochId,'epoch1');
 assert.equal(assessReviewedGrant(scope,g,policy,snapshot,true,now).authorityGranted,false);
 for(const changes of [{confirmed:false},{maxActions:6},{maxLevel:'predictive'},{expiresAt:now.toISOString()},{expiresAt:'2026-12-22T00:00:00Z'},{expectedSnapshotDigest:'b'.repeat(64)},{expectedConstraintsDigest:'b'.repeat(64)}])
  assert.equal(buildReviewedGrant(scope,'owner',snapshot,policy,{...decision,...changes},now),null);
 assert.equal(buildReviewedGrant(scope,'owner',snapshot,{...policy,effect:'outgoing_transfer'},decision,now),null);
 assert.equal(buildReviewedGrant(scope,'owner',{...snapshot,evidence:evidence.slice(1)},policy,decision,now),null);
});
test('regression, owner revocation, stale evidence, expiry and narrowed policy contract review eligibility',()=>{
 const g=buildReviewedGrant(scope,'owner',snapshot,policy,decision,now);
 assert.equal(assessReviewedGrant(scope,g,policy,snapshot,true,now).eligibleForPolicyReview,true);
 assert.equal(assessReviewedGrant(scope,g,policy,snapshot,false,now).reason,'owner_changed');
 assert.equal(assessReviewedGrant(scope,{...g,status:'revoked'},policy,snapshot,true,now).reason,'expired_or_revoked');
 assert.equal(assessReviewedGrant(scope,g,policy,snapshot,true,new Date(g.expiresAt)).reason,'expired_or_revoked');
 assert.equal(assessReviewedGrant(scope,g,{...policy,maxActions:2},snapshot,true,now).reason,'ceiling_changed');
 assert.equal(assessReviewedGrant(scope,g,policy,{...snapshot,epoch:{...epoch,status:'revoked'}},true,now).reason,'supervision_changed');
 const changed={...snapshot,evidence:[...evidence,{...evidence[0],outputId:'new',sourceReceiptId:'new'}]};
 assert.equal(assessReviewedGrant(scope,g,policy,changed,true,now).reason,'evidence_changed');
 assert.equal(assessReviewedGrant(scope,g,{...policy,effect:'unknown'},snapshot,true,now).eligibleForPolicyReview,false);
});
test('transactional grant service rechecks owner and records no grant on stale review',async()=>{
 let writes=0,owner=true,checks=0;
 const service=createReviewedGrantService({run:async(s,work)=>work({
  currentOwner:async()=>owner&&++checks!==2,policy:async()=>policy,snapshot:async()=>snapshot,
  record:async()=>{writes++;return true;},revoke:async()=>{writes++;return true;}
 })},()=>now);
 assert.equal(await service.record(scope,'owner',decision),null);
 assert.equal(writes,0);
 checks=3;
 assert.equal((await service.record(scope,'owner',decision)).grantId,'grant1');
 assert.equal(await service.revoke(scope,'owner','grant1'),true);
 owner=false;
 assert.equal(await service.revoke(scope,'owner','grant1'),false);
 assert.equal(writes,2);
});
