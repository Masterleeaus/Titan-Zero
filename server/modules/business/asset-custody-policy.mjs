// #1153: serialized equipment only. No vehicle dispatch or safety certification.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const conditions=['unknown','new','good','fair','poor','damaged','unserviceable'];
const usable=['new','good','fair'];
export function custodyId(value){
 if(typeof value!=='string'||!UUID.test(value))throw new TypeError('Invalid custody identity');
 return value.toLowerCase();
}
function revision(value){
 if(!Number.isSafeInteger(value)||value<1||value>2147483646)throw new TypeError('Invalid asset revision');
 return value;
}
function exact(input,keys){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw new TypeError('Invalid custody request');
}
export function issueInput(input){
 exact(input,['id','jobId','visitId','expectedVersion']);
 if(revision(input.expectedVersion)>2147483645)throw new TypeError('Asset revision exhausted');
 return {id:custodyId(input.id),jobId:custodyId(input.jobId),visitId:input.visitId==null?null:custodyId(input.visitId),expectedVersion:revision(input.expectedVersion)};
}
export function returnInput(input){
 exact(input,['id','commandId','expectedVersion','conditionState']);
 if(!conditions.includes(input.conditionState))throw new TypeError('Invalid return condition');
 return {id:custodyId(input.id),commandId:custodyId(input.commandId),expectedVersion:revision(input.expectedVersion),conditionState:input.conditionState};
}
export function canIssue(asset,job,visit,input){
 return !!asset&&['equipment','tool'].includes(asset.assetType)&&['registered','available'].includes(asset.lifecycleState)&&usable.includes(asset.conditionState)&&asset.version===input.expectedVersion&&!!job&&['scheduled','in_progress'].includes(job.status)&&(input.visitId===null||!!visit&&visit.workOrderId===input.jobId&&['scheduled','arrived','in_progress'].includes(visit.status));
}
export function returnLifecycle(condition){
 if(!conditions.includes(condition))throw new TypeError('Invalid return condition');
 // A return is evidence of custody release, not a repair or maintenance release.
 return usable.includes(condition)?'available':condition==='damaged'?'damaged':'under_maintenance';
}
export function sameIssue(row,assetId,v){
 return row.assetId===assetId&&row.jobId===v.jobId&&row.visitId===v.visitId&&row.issueVersion===v.expectedVersion&&row.returnCommandId===null;
}
export function sameReturn(row,assetId,v){
 return row.assetId===assetId&&row.returnCommandId===v.commandId&&row.returnVersion===v.expectedVersion&&row.returnCondition===v.conditionState;
}
