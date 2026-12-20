import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAssetRegistration,planAssetCondition,listAssets,registerAsset,changeAssetCondition} from '../../server/modules/business/asset-register.mjs';
import {isUnchangedBusinessRow} from '../../server/modules/business/business-mutation-result.mjs';
const C='11111111-1111-4111-8111-111111111111',A='22222222-2222-4222-8222-222222222222';
const fields={assetType:'equipment',name:'Vacuum',serialNumber:'V-01',conditionState:'good'};
const row={id:A,companyId:C,...fields,lifecycleState:'registered',version:1};
test('register validates the donor asset types and rejects spoofed authority or tenant',()=>{
 assert.deepEqual(validateAssetRegistration({...fields,name:' Vacuum '}),fields);
 for(const patch of [{companyId:C},{authority:{execution_granted:true}},{lifecycleState:'assigned'},{assetType:'bad'},{conditionState:'bad'},{serialNumber:' '},{name:'\u0000x'}])assert.throws(()=>validateAssetRegistration({...fields,...patch}));
});
test('condition change marks hazards and never clears maintenance or active custody',()=>{
 assert.deepEqual(planAssetCondition(row,'unserviceable'),{conditionState:'unserviceable',lifecycleState:'under_maintenance'});
 assert.deepEqual(planAssetCondition(row,'damaged'),{conditionState:'damaged',lifecycleState:'damaged'});
 assert.deepEqual(planAssetCondition({...row,lifecycleState:'under_maintenance'},'good'),{conditionState:'good',lifecycleState:'under_maintenance'});
 for(const state of ['retired','lost','assigned','in_service'])assert.equal(planAssetCondition({...row,lifecycleState:state},'good'),null);
});
test('tenant filters and bounded query parameters',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}};
 await listAssets(client,C,{assetType:'vehicle',limit:12});
 assert.match(calls[0].sql,/company_id=\$1/);
 assert.deepEqual(calls[0].args,[C,'vehicle',null,12,0]);
 await assert.rejects(listAssets(client,'bad'),TypeError);
 await assert.rejects(listAssets(client,C,{limit:101}),RangeError);
 assert.equal(calls.length,1);
});
test('registration uses canonical identity, and exact retries are no-ops',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[]:[{...row}]};}};
 assert.equal(isUnchangedBusinessRow(await registerAsset(client,C,A,fields)),true);
 assert.match(calls[0].sql,/ON CONFLICT DO NOTHING/);
 assert.deepEqual(calls[0].args,[C,A,'equipment','Vacuum','V-01','good','registered']);
 assert.match(calls[1].sql,/FOR UPDATE/);
});
test('changed retry or cross-tenant missing row never claims success',async()=>{
 for(const existing of [[],[{...row,version:2}],[{...row,name:'Other'}]]){
  let count=0;const client={query:async()=>({rows:++count===1?[]:existing})};
  assert.equal(await registerAsset(client,C,A,fields),null);
 }
});
test('condition update locks row, checks version and emits one scoped mutation',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[{...row}]:[{...row,conditionState:'damaged',lifecycleState:'damaged',version:2}]};}};
 const result=await changeAssetCondition(client,C,A,1,'damaged');
 assert.equal(result.version,2);assert.match(calls[0].sql,/FOR UPDATE/);
 assert.match(calls[1].sql,/company_id=\$1 AND id=\$2 AND version=\$3/);
 assert.deepEqual(calls[1].args,[C,A,1,'damaged','damaged']);
});
test('stale versions and active custody do not update, unchanged condition is no-op',async()=>{
 for(const [record,version,expectedNoop] of [[row,2,false],[{...row,lifecycleState:'assigned'},1,false],[row,1,true]]){
  let count=0;const client={query:async()=>{count++;return {rows:[{...record}]};}};
  const result=await changeAssetCondition(client,C,A,version,'good');
  assert.equal(count,1);
  if(expectedNoop)assert.equal(isUnchangedBusinessRow(result),true);else assert.equal(result,null);
 }
});
