// #1153: caller must use canonical businessHandler + withTenant transaction.
import {custodyId,issueInput,returnInput,canIssue,sameIssue,sameReturn} from './asset-custody-policy.mjs';
import {unchangedBusinessRow} from './business-mutation-result.mjs';
const columns='id,company_id AS "companyId",asset_id AS "assetId",work_order_id AS "jobId",visit_id AS "visitId",issue_version AS "issueVersion",issued_at AS "issuedAt",return_command_id AS "returnCommandId",return_version AS "returnVersion",return_condition AS "returnCondition",returned_at AS "returnedAt"';
const table='public.business_asset_custody';
async function assetLock(c,co,asset){
 return (await c.query('SELECT id,asset_type AS "assetType",lifecycle_state AS "lifecycleState",condition_state AS "conditionState",version FROM public.business_assets WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,asset])).rows[0]??null;
}
async function existing(c,co,key){
 return (await c.query('SELECT '+columns+' FROM '+table+' WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,key])).rows[0]??null;
}
export async function issueEquipment(c,companyId,assetId,input){
 const co=custodyId(companyId),asset=custodyId(assetId),v=issueInput(input);
 // Lock parent job before visit, consistent with the native visit writer.
 const job=(await c.query('SELECT id,status FROM public.work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,v.jobId])).rows[0];
 if(!job)return null;
 const visit=v.visitId===null?null:(await c.query('SELECT id,work_order_id AS "workOrderId",status FROM public.visits WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,v.visitId])).rows[0];
 if(v.visitId!==null&&(!visit||visit.workOrderId!==v.jobId))return null;
 const row=await assetLock(c,co,asset);if(!row)return null;
 const old=await existing(c,co,v.id);
 if(old)return sameIssue(old,asset,v)&&row.lifecycleState==='assigned'&&row.version===v.expectedVersion+1?unchangedBusinessRow(old):null;
 if(!canIssue(row,job,visit,v))return null;
 const saved=(await c.query('INSERT INTO '+table+'(company_id,id,asset_id,work_order_id,visit_id,issue_version) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING '+columns,[co,v.id,asset,v.jobId,v.visitId,v.expectedVersion])).rows[0];
 if(!saved)return null;
 // The migration trigger atomically changes the existing asset lifecycle.
 return saved;
}
export async function returnEquipment(c,companyId,assetId,input){
 const co=custodyId(companyId),asset=custodyId(assetId),v=returnInput(input);
 // A return must remain possible after a job or visit closes.
 const row=await assetLock(c,co,asset);if(!row)return null;
 const old=await existing(c,co,v.id);if(!old||old.assetId!==asset)return null;
 if(old.returnCommandId!==null)return sameReturn(old,asset,v)?unchangedBusinessRow(old):null;
 if(!['equipment','tool'].includes(row.assetType)||row.lifecycleState!=='assigned'||row.version!==v.expectedVersion||old.issueVersion+1!==v.expectedVersion)return null;
 const saved=(await c.query('UPDATE '+table+' SET return_command_id=$4,return_version=$5,return_condition=$6,returned_at=now() WHERE company_id=$1 AND id=$2 AND asset_id=$3 AND returned_at IS NULL RETURNING '+columns,[co,v.id,asset,v.commandId,v.expectedVersion,v.conditionState])).rows[0];
 if(!saved)throw Error('Custody changed inside return transaction');
 // The migration trigger atomically changes condition and lifecycle.
 return saved;
}
export async function listEquipmentCustody(c,companyId,assetId,offset=0){
 const co=custodyId(companyId),asset=custodyId(assetId);
 if(!Number.isSafeInteger(offset)||offset<0||offset>100000)throw new TypeError('Invalid custody page');
 const rows=(await c.query('SELECT '+columns+' FROM '+table+' WHERE company_id=$1 AND asset_id=$2 ORDER BY issued_at DESC,id LIMIT 51 OFFSET $3',[co,asset,offset])).rows;
 return {companyId:co,assetId:asset,offset,limit:50,hasMore:rows.length>50,rows:rows.slice(0,50)};
}
