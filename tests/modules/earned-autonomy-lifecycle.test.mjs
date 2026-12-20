import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCanonicalOutcome,assessContinuity} from '../../server/modules/approvals/earned-autonomy-intake.ts';
import {createAutonomyLifecycle} from '../../server/modules/approvals/earned-autonomy-lifecycle.ts';
const scope={companyId:'company-a',domain:'jobs',action:'review',risk:'low',policyRevision:'p1'};
const from='2026-11-19T00:00:00Z',through='2026-12-19T00:00:00Z',now=new Date(through);
const receipt={scope,effect:'non_transfer',epochId:'epoch-1',outputId:'output-1',outputVersion:'v1',producerId:'agent-1',receiptId:'receipt-1',
 observedAt:from,actualEffect:true,final:true,supervised:true,policyCompliant:true,corrected:false,reversed:false,sourceDigest:'a'.repeat(64)};
const continuity={scope,epochId:'epoch-1',observationId:'obs-1',observerId:'observer-1',sourceDigest:'b'.repeat(64),
 observedFrom:from,observedThrough:through,continuous:true,independent:true,interrupted:false};
test('native donor trust-cycle semantics accept actual supervised effect but never self-verify',()=>{
 const r=assessCanonicalOutcome(scope,receipt,now);
 assert.equal(r.sourceValidated,true);assert.equal(r.sourceReceiptId,'receipt-1');
 assert.match(r.outputVersion,/^[a-f0-9]{64}$/);
 assert.equal(Object.hasOwn(r,'verdict'),false);
 assert.notEqual(r.outputVersion,assessCanonicalOutcome(scope,{...receipt,sourceDigest:'c'.repeat(64)},now).outputVersion);
 for(const change of [{policyCompliant:false},{corrected:true},{reversed:true},{reversed:undefined}])
  assert.equal(assessCanonicalOutcome(scope,{...receipt,...change},now).sourceValidated,false);
 for(const change of [{final:false},{actualEffect:false},{supervised:false},{effect:'outgoing_transfer'},{scope:{...scope,companyId:'other'}},{observedAt:'2026-12-20T00:00:00Z'}])
  assert.equal(assessCanonicalOutcome(scope,{...receipt,...change},now),null);
});
test('continuity must be explicitly verified, independent, uninterrupted and not future dated',()=>{
 assert.equal(assessContinuity(scope,continuity,now).observationId,'obs-1');
 for(const change of [{continuous:false},{independent:false},{interrupted:true},{observedThrough:'2026-12-20T00:00:00Z'},{scope:{...scope,policyRevision:'p2'}}])
  assert.equal(assessContinuity(scope,{...continuity,...change},now),null);
});
test('lifecycle uses opaque references and trusted transactional sources; missing source never writes',async()=>{
 let writes=0;let resolved=[];
 const service=createAutonomyLifecycle({run:async(s,work)=>work({
  resolveOutcome:async(q,ref)=>{resolved.push(ref);return ref==='r1'?receipt:null;},
  resolveContinuity:async(q,ref)=>ref==='c1'?continuity:null,
  record:async r=>{writes++;assert.equal(r.sourceValidated,true);return 'recorded';},
  advance:async r=>{writes++;assert.equal(r.observationId,'obs-1');return 'duplicate';},
  interrupt:async()=>false
 })},()=>now);
 assert.equal(await service.record(scope,'missing'),'unqualified_source');
 assert.equal(await service.record(scope,'r1'),'recorded');
 assert.equal(await service.observe(scope,'c1'),'duplicate');
 assert.equal(await service.observe(scope,'missing'),'unqualified_source');
 assert.equal(await service.interrupt(scope,'epoch-1','non-owner','paused'),false);
 assert.equal(writes,2);assert.deepEqual(resolved,['missing','r1']);
});
