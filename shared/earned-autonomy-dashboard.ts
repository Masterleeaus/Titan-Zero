/** Non-authorizing owner read contract. No customer data or raw receipt IDs. */
export const AUTONOMY_PROGRESS_PATH='/api/approvals/autonomy-progress';
export type AutonomyProgressStatus='supervised'|'qualified_for_review'|'not_active'|'unclassified';
export interface AutonomyProgressRow {
 id:string;domain:string;action:string;risk:string;policyRevision:string;
 status:AutonomyProgressStatus;observedDays:number;verifiedOutputs:number;
 historicalOutputs:number;contradictedOutputs:number;calibration:'not_assessed';
}
export interface AutonomyProgressView {
 companyId:string;state:'available'|'unavailable';rows:AutonomyProgressRow[];
 truncated:boolean;requiredOutputs:20;requiredDays:30;authorityGranted:false;
}
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function obj(v:unknown):v is Record<string,unknown>{return v!==null&&typeof v==='object'&&!Array.isArray(v);}
export function parseAutonomyProgress(v:unknown,companyId:string):AutonomyProgressView {
 if(!obj(v)||v.companyId!==companyId||!id(companyId)||!['available','unavailable'].includes(String(v.state))||
 typeof v.truncated!=='boolean'||v.requiredOutputs!==20||v.requiredDays!==30||v.authorityGranted!==false||!Array.isArray(v.rows)||v.rows.length>20||
 (v.state==='unavailable'&&(v.rows.length!==0||v.truncated)))throw Error('Invalid trust progress response');
 const seen=new Set<string>();
 const rows=v.rows.map(r=>{
  if(!obj(r)||![r.id,r.domain,r.action,r.risk,r.policyRevision].every(id)||!['low','medium','high','critical'].includes(String(r.risk))||
   !['supervised','qualified_for_review','not_active','unclassified'].includes(String(r.status))||
   ![r.observedDays,r.verifiedOutputs,r.historicalOutputs,r.contradictedOutputs].every(count)||r.calibration!=='not_assessed')
   throw Error('Invalid trust progress row');
  const row=r as unknown as AutonomyProgressRow;
  if(seen.has(row.id)||row.verifiedOutputs>row.historicalOutputs||row.contradictedOutputs>row.historicalOutputs||
   (row.status==='qualified_for_review'&&(row.observedDays<30||row.verifiedOutputs<20))||
   (['not_active','unclassified'].includes(row.status)&&(row.observedDays!==0||row.verifiedOutputs!==0)))throw Error('Invalid trust progress counts');
  seen.add(row.id);
  return {id:row.id,domain:row.domain,action:row.action,risk:row.risk,policyRevision:row.policyRevision,status:row.status,
   observedDays:row.observedDays,verifiedOutputs:row.verifiedOutputs,historicalOutputs:row.historicalOutputs,contradictedOutputs:row.contradictedOutputs,calibration:'not_assessed' as const};
 });
 return {companyId,state:v.state as AutonomyProgressView['state'],rows,truncated:v.truncated,requiredOutputs:20,requiredDays:30,authorityGranted:false};
}
