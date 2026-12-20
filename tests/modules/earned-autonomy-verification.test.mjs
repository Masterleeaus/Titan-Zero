import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCanonicalOutcome} from '../../server/modules/approvals/earned-autonomy-intake.ts';
import {parseVerification,createAutonomyVerification} from '../../server/modules/approvals/earned-autonomy-verification.ts';
const companyId='company-a',scope={companyId,domain:'jobs',action:'jobs.completion_review',risk:'low',policyRevision:'p1'};
const now=new Date('2026-12-19T00:00:00Z');
const source={scope,effect:'non_transfer',epochId:'e1',outputId:'o1',outputVersion:'v1',producerId:'agent',receiptId:'r1',
 observedAt:now.toISOString(),actualEffect:true,final:true,supervised:true,policyCompliant:true,corrected:false,reversed:false,sourceDigest:'a'.repeat(64)};
const intake=assessCanonicalOutcome(scope,source,now);
const evidence={scope,outputId:intake.outputId,outputVersion:intake.outputVersion,observedAt:intake.observedAt,verifiedAt:null,verdict:'unconfirmed',
 verifier:null,final:true,supervised:true,supervisionEpochId:intake.epochId,producerId:intake.producerId,sourceReceiptId:intake.sourceReceiptId,sourceValidated:true};
const input={domain:scope.domain,action:scope.action,risk:scope.risk,policyRevision:scope.policyRevision,outputId:evidence.outputId,outputVersion:evidence.outputVersion,expectedRevision:0,verdict:'correct'};
function service(overrides={}){
 const calls=[];const s=createAutonomyVerification({run:async(s,work)=>{assert.deepEqual(s,scope);return work({
  role:async()=> 'owner',evidence:async()=>evidence,resolveSource:async()=>source,
  append:async(a,r)=>{calls.push({a,r});return r.expectedRevision+1;},...overrides
 });}},()=>now);
 return {s,calls};
}
test('verification uses only server tenant and authenticated actor, strict body and exact source',async()=>{
 const {s,calls}=service();
 assert.deepEqual(await s.verify(companyId,'owner',input),{kind:'recorded',revision:1});
 assert.equal(calls[0].a,'owner');assert.equal(calls[0].r.scope.companyId,companyId);
 for(const bad of [{...input,companyId:'other'},{...input,actorId:'owner'},{...input,sourceValidated:true},{...input,expectedRevision:-1},{...input,verdict:'verified'}])
  assert.equal(parseVerification(companyId,bad),null);
 assert.equal(calls.length,1);
});
test('no self verification, lost membership, changed output, reversed source or receipt substitution',async()=>{
 const cases=[
  [service(), 'agent','forbidden'],
  [service({role:async()=>null}), 'owner','forbidden'],
  [service({evidence:async()=>({...evidence,outputVersion:'changed'})}), 'owner','conflict'],
  [service({resolveSource:async()=>({...source,reversed:true})}), 'owner','source_unverified'],
  [service({resolveSource:async()=>({...source,receiptId:'other'})}), 'owner','source_unverified'],
  [service({resolveSource:async()=>null}), 'owner','source_unverified']
 ];
 for(const [{s,calls},actor,kind] of cases){assert.equal((await s.verify(companyId,actor,input)).kind,kind);assert.equal(calls.length,0);}
 let roleCalls=0;
 const lost=service({role:async()=>++roleCalls===1?'owner':null});
 assert.equal((await lost.s.verify(companyId,'owner',input)).kind,'forbidden');
 assert.equal(lost.calls.length,0);
});
test('negative correction remains available when original source is missing; database conflict is mapped after rollback',async()=>{
 const negative=service({resolveSource:async()=>{throw Error('must not resolve for revocation');}});
 assert.equal((await negative.s.verify(companyId,'owner',{...input,verdict:'revoked'})).kind,'recorded');
 const conflict=service({append:async()=>{throw Object.assign(Error('stale'),{code:'40001'});}});
 assert.equal((await conflict.s.verify(companyId,'owner',input)).kind,'conflict');
});
