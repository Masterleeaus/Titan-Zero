// #1153: native PostgreSQL adaptation of the Field Service Workforce
// equipment-register.mjs and Asset.schema.json lifecycle/condition concepts.
// Donor e74cfa4523de1fc33fa7c7b867cc90accecc2923, runtime blob adad3aaee679e3596ca494526808c44a503f1ad6.
// The donor's process-local Map and implicit authority are not imported.
// Call only within the existing authenticated businessHandler + withTenant boundary.
import { unchangedBusinessRow } from './business-mutation-result.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES=['equipment','vehicle','tool','ppe_reusable','container','other'];
const CONDITIONS=['unknown','new','good','fair','poor','damaged','unserviceable'];
// Assignment and custody require a separately verified command boundary.
const STATES=['registered','available','assigned','in_service','maintenance_due','under_maintenance','damaged','lost','retired'];
const SELECT='id,company_id AS "companyId",asset_type AS "assetType",name,serial_number AS "serialNumber",condition_state AS "conditionState",lifecycle_state AS "lifecycleState",version,created_at AS "createdAt",updated_at AS "updatedAt"';
const id=v=>{if(typeof v!=='string'||!UUID.test(v))throw new TypeError('Invalid identifier');return v.toLowerCase();};
function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError('Invalid integer');return v;}
function strict(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new TypeError('Invalid asset input');}
function clean(value,max){if(typeof value!=='string'||!value.trim()||value.trim().length>max||Array.prototype.some.call(value, (_, index) => { const code = value.charCodeAt(index); return code <= 31 || code === 127; }))throw new TypeError('Invalid asset text');return value.trim();}
export function validateAssetRegistration(input){
 strict(input,['assetType','name','serialNumber','conditionState']);
 const {assetType,name,serialNumber=null,conditionState='unknown'}=input;
 if(!TYPES.includes(assetType)||!CONDITIONS.includes(conditionState))throw new TypeError('Invalid asset fields');
 return {assetType,name:clean(name,200),serialNumber:serialNumber===null?null:clean(serialNumber,128),conditionState};
}
function stateOnRegister(condition){return condition==='damaged'?'damaged':condition==='unserviceable'?'under_maintenance':'registered';}
export function planAssetCondition(row,conditionState){
 if(!row||!STATES.includes(row.lifecycleState)||!CONDITIONS.includes(row.conditionState)||!CONDITIONS.includes(conditionState))throw new TypeError('Invalid asset condition');
 // Do not change condition on retired/lost items or release an active assignment.
 if(['retired','lost','assigned','in_service'].includes(row.lifecycleState))return null;
 let lifecycleState=row.lifecycleState;
 if(conditionState==='damaged')lifecycleState='damaged';
 if(conditionState==='unserviceable')lifecycleState='under_maintenance';
 // An improved condition alone does not clear an existing maintenance hold.
 return {conditionState,lifecycleState};
}
export async function listAssets(client,companyId,filters={}){
 strict(filters,['assetType','lifecycleState','limit','offset']);
 const {assetType=null,lifecycleState=null,limit=100,offset=0}=filters;
 if(assetType!==null&&!TYPES.includes(assetType)||lifecycleState!==null&&!STATES.includes(lifecycleState))throw new TypeError('Invalid asset filter');
 return (await client.query('SELECT '+SELECT+' FROM public.business_assets WHERE company_id=$1 AND ($2::text IS NULL OR asset_type=$2) AND ($3::text IS NULL OR lifecycle_state=$3) ORDER BY name,id LIMIT $4 OFFSET $5',[id(companyId),assetType,lifecycleState,integer(limit,1,100),integer(offset,0,100000)])).rows;
}
export async function readAsset(client,companyId,assetId,lock=false){
 return (await client.query('SELECT '+SELECT+' FROM public.business_assets WHERE company_id=$1 AND id=$2'+(lock?' FOR UPDATE':''),[id(companyId),id(assetId)])).rows[0]??null;
}
export async function registerAsset(client,companyId,assetId,input){
 const co=id(companyId),key=id(assetId),v=validateAssetRegistration(input);
 const rows=(await client.query('INSERT INTO public.business_assets(company_id,id,asset_type,name,serial_number,condition_state,lifecycle_state) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING '+SELECT,[co,key,v.assetType,v.name,v.serialNumber,v.conditionState,stateOnRegister(v.conditionState)])).rows;
 if(rows.length===1)return rows[0];
 const current=await readAsset(client,co,key,true);
 // Exact creation retry only. A different asset or changed revision must reconcile.
 if(!current||current.version!==1||current.lifecycleState!==stateOnRegister(v.conditionState)||Object.keys(v).some(k=>v[k]!==current[k]))return null;
 return unchangedBusinessRow(current);
}
export async function changeAssetCondition(client,companyId,assetId,expectedVersion,conditionState){
 const co=id(companyId),key=id(assetId),version=integer(expectedVersion,1,2147483646);
 if(!CONDITIONS.includes(conditionState))throw new TypeError('Invalid asset condition');
 const current=await readAsset(client,co,key,true);
 if(!current||current.version!==version)return null;
 const next=planAssetCondition(current,conditionState);
 if(!next)return null;
 if(current.conditionState===next.conditionState&&current.lifecycleState===next.lifecycleState)return unchangedBusinessRow(current);
 return (await client.query('UPDATE public.business_assets SET condition_state=$4,lifecycle_state=$5,version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2 AND version=$3 RETURNING '+SELECT,[co,key,version,next.conditionState,next.lifecycleState])).rows[0]??null;
}
