import test from 'node:test';
import assert from 'node:assert/strict';
import {createJobReviewReceiptResolver} from '../../server/modules/approvals/earned-autonomy-job-receipt.ts';
import {assessCanonicalOutcome} from '../../server/modules/approvals/earned-autonomy-intake.ts';
const co='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const scope={companyId:co,domain:'jobs',action:'jobs.completion_review',risk:'low',policyRevision:'p1'};
const row={company_id:co,effect:'visit_completed_review',record_id:id,staff_task_id:'33333333-3333-4333-8333-333333333333',
 actor_user_id:'human-requester',run_key:'a'.repeat(64),created_at:new Date('2026-12-19T00:00:00Z')};
const ref='visit_completed_review:'+id;
const db={query:async(sql,args)=>{assert.deepEqual(args,[co,'visit_completed_review',id]);assert.match(sql,/smart_task_record_effect_receipts/);assert.match(sql,/smart_task_run_claims/);assert.match(sql,/c\.phase='completed'/);return {rows:[row]};}};
test('native Job Completion effect requires separate supervised agent binding and independent verification',async()=>{
 const resolve=createJobReviewReceiptResolver(async(client,s,receiptId,runKey)=>{
  assert.equal(client,db);assert.equal(s,scope);
  return {scope,receiptId,runKey,epochId:'e1',producerId:'agent-1',supervised:true,policyCompliant:true,corrected:false,reversed:false};
 });
 const result=await resolve(db,scope,ref);
 assert.equal(result.producerId,'agent-1');assert.notEqual(result.producerId,row.actor_user_id);
 assert.equal(result.actualEffect,true);assert.equal(result.final,true);
 assert.equal(Object.hasOwn(result,'verdict'),false);
 const intake=assessCanonicalOutcome(scope,result,new Date('2026-12-19T00:00:00Z'));
 assert.equal(intake.sourceValidated,true);assert.equal(Object.hasOwn(intake,'verdict'),false);
});
test('no runtime binding, changed source, foreign tenant or unsupported action refuses intake',async()=>{
 assert.equal(await createJobReviewReceiptResolver(async()=>null)(db,scope,ref),null);
 const resolve=createJobReviewReceiptResolver(async(client,s,receiptId,runKey)=>({scope,receiptId,runKey:'b'.repeat(64),epochId:'e1',producerId:'agent',supervised:true}));
 assert.equal(await resolve(db,scope,ref),null);
 assert.equal(await resolve(db,{...scope,action:'payments.transfer'},ref),null);
 assert.equal(await resolve({query:async()=>({rows:[{...row,company_id:'other'}]})},scope,ref),null);
});
