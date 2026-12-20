import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutonomyDashboardReader,projectAutonomyProgress} from '../../server/modules/approvals/earned-autonomy-dashboard.ts';
const companyId='11111111-1111-4111-8111-111111111111';
const scope={companyId,domain:'jobs',action:'jobs.completion_review',risk:'low',policyRevision:'p1'};
const now=new Date('2026-12-19T00:00:00Z'),from='2026-11-19T00:00:00Z';
const epoch={scope,id:'e1',status:'active',startedAt:from,observedThrough:now.toISOString()};
const evidence=Array.from({length:20},(_,i)=>({scope,outputId:'o'+i,outputVersion:'v1',observedAt:from,verifiedAt:from,
 verdict:'correct',verifier:'owner',final:true,supervised:true,supervisionEpochId:epoch.id,producerId:'agent',verifierId:'owner',
 sourceReceiptId:'r'+i,sourceValidated:true}));
test('actual current epoch evidence shows progress, unknown actions do not qualify',()=>{
 const p=projectAutonomyProgress(scope,{epoch,evidence},now);
 assert.equal(p.status,'qualified_for_review');assert.equal(p.verifiedOutputs,20);assert.equal(p.observedDays,30);
 const incomplete=projectAutonomyProgress(scope,{epoch,evidence:evidence.slice(1)},now);
 assert.equal(incomplete.status,'supervised');assert.equal(incomplete.verifiedOutputs,19);
 const unknown=projectAutonomyProgress({...scope,action:'payments.transfer'},{epoch,evidence},now);
 assert.equal(unknown.status,'unclassified');assert.equal(unknown.verifiedOutputs,0);
 const missing=projectAutonomyProgress(scope,{epoch:null,evidence},now);
 assert.equal(missing.status,'not_active');assert.equal(missing.historicalOutputs,20);
});
function fakePool(roles,available){
 const sqls=[];let calls=0;
 return {sqls,pool:{connect:async()=>({release(){},async query(sql,args){
  sqls.push(sql);
  if(sql.includes('business_actor_role')){assert.equal(args[0],companyId);return {rows:[{role:roles[calls++]??null}]};}
  if(sql.includes('to_regclass'))return {rows:[{available}]};
  if(sql.includes('UNION SELECT'))return {rows:[]};
  return {rows:[]};
 }})}};
}
test('owner check precedes schema discovery, unavailable is explicit, owner rechecked',async()=>{
 const denied=fakePool(['admin'],true);
 assert.deepEqual(await createAutonomyDashboardReader(denied.pool).read(companyId,'admin'),{kind:'forbidden'});
 assert.equal(denied.sqls.some(x=>x.includes('to_regclass')),false);
 const absent=fakePool(['owner','owner'],false);
 const response=await createAutonomyDashboardReader(absent.pool).read(companyId,'owner');
 assert.equal(response.kind,'ok');assert.equal(response.view.state,'unavailable');assert.equal(response.view.authorityGranted,false);
 const lost=fakePool(['owner','member'],true);
 assert.deepEqual(await createAutonomyDashboardReader(lost.pool).read(companyId,'owner'),{kind:'forbidden'});
});
