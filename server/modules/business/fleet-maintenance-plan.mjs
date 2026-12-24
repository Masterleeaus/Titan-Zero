// #1154 candidate: configuration only, on existing vehicle schedules and renewals.
// Run within the canonical businessHandler / withTenant transaction. No dispatch or
// return-to-service authority, no scheduler, no money movement. Last-command replay
// is intentionally limited to the current version; older commands must reconcile.
import { unchangedBusinessRow } from './business-mutation-result.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY=/^[a-z][a-z0-9_]{0,63}$/;
function id(v){if(typeof v!=='string'||!UUID.test(v))throw new TypeError('Invalid identifier');return v.toLowerCase();}
function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError('Invalid maintenance integer');return v;}
function key(v){if(typeof v!=='string'||!KEY.test(v))throw new TypeError('Invalid maintenance type');return v;}
function day(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'1900-01-01'||v>'2200-12-31'||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw new TypeError('Invalid renewal date');return v;}
function strict(v,fields){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==fields.length||fields.some(k=>!Object.hasOwn(v,k)))throw new TypeError('Invalid maintenance fields');}
const DEFINITIONS={
 schedule:{table:'public.business_vehicle_schedules',key:'service_type',label:'serviceType',fields:['intervalKm','intervalMonths','isActive'],cols:['interval_km','interval_months','active'],select:'service_type AS "serviceType",interval_km AS "intervalKm",interval_months AS "intervalMonths",active AS "isActive"'},
 renewal:{table:'public.business_vehicle_renewals',key:'renewal_type',label:'renewalType',fields:['dueOn','isActive'],cols:['due_on','active'],select:'renewal_type AS "renewalType",due_on::text AS "dueOn",active AS "isActive"'},
};
function definition(kind){if(!Object.hasOwn(DEFINITIONS,kind))throw new TypeError('Invalid maintenance kind');return DEFINITIONS[kind];}
export function validateMaintenancePlan(kind,input){
 const d=definition(kind);strict(input,[d.label,...d.fields,'expectedVersion','commandId']);
 if(typeof input.isActive!=='boolean')throw new TypeError('Invalid active flag');
 const base={[d.label]:key(input[d.label]),isActive:input.isActive,expectedVersion:integer(input.expectedVersion,0,2147483646),commandId:id(input.commandId)};
 if(kind==='renewal')return {...base,dueOn:day(input.dueOn)};
 const intervalKm=input.intervalKm===null?null:integer(input.intervalKm,1,1000000);
 const intervalMonths=input.intervalMonths===null?null:integer(input.intervalMonths,1,120);
 if(intervalKm===null&&intervalMonths===null)throw new TypeError('Service interval required');
 return {...base,intervalKm,intervalMonths};
}
function projection(d){return 'company_id AS "companyId",asset_id AS "assetId",version,last_command_id AS "lastCommandId",'+d.select;}
async function vehicle(c,co,asset,lock){return (await c.query("SELECT id,lifecycle_state AS \"lifecycleState\" FROM public.business_assets WHERE company_id=$1 AND id=$2 AND asset_type='vehicle'"+(lock?' FOR UPDATE':''),[co,asset])).rows[0]??null;}
export async function readMaintenancePlans(c,companyId,assetId){
 const co=id(companyId),asset=id(assetId);if(!await vehicle(c,co,asset,false))return null;
 const data={};
 for(const kind of ['schedule','renewal']){const d=definition(kind);const rows=(await c.query('SELECT '+projection(d)+' FROM '+d.table+' WHERE company_id=$1 AND asset_id=$2 ORDER BY '+d.key+' LIMIT 101',[co,asset])).rows;data[kind+'s']=rows.slice(0,100);data[kind+'sTruncated']=rows.length>100;}
 return {companyId:co,assetId:asset,...data,dispatchAuthority:false};
}
export async function writeMaintenancePlan(c,companyId,assetId,kind,input){
 const co=id(companyId),asset=id(assetId),d=definition(kind),v=validateMaintenancePlan(kind,input),type=v[d.label],args=[co,asset,type];
 const car=await vehicle(c,co,asset,true);if(!car)return null;
 const current=(await c.query('SELECT '+projection(d)+' FROM '+d.table+' WHERE company_id=$1 AND asset_id=$2 AND '+d.key+'=$3 FOR UPDATE',args)).rows[0]??null;
 if(current?.lastCommandId===v.commandId){
  return current.version===v.expectedVersion+1&&d.fields.every(f=>current[f]===v[f])?unchangedBusinessRow(current):null;
 }
 if(['retired','lost'].includes(car.lifecycleState))return null;
 if((current?.version??0)!==v.expectedVersion)return null;
 const values=d.fields.map(f=>v[f]);
 if(!current){
  // Bound configuration rows per vehicle and kind, so the read projection cannot hide newly created plans.
  const count=(await c.query('SELECT count(*)::integer AS n FROM '+d.table+' WHERE company_id=$1 AND asset_id=$2',args.slice(0,2))).rows[0]?.n;
  if(!Number.isSafeInteger(count)||count>=100)return null;
  const binds=d.cols.map((_,i)=>'$'+(i+4));
  return (await c.query('INSERT INTO '+d.table+'(company_id,asset_id,'+d.key+','+d.cols.join(',')+',last_command_id) VALUES($1,$2,$3,'+binds.join(',')+',$'+(values.length+4)+') ON CONFLICT DO NOTHING RETURNING '+projection(d),[...args,...values,v.commandId])).rows[0]??null;
 }
 const sets=d.cols.map((col,i)=>col+'=$'+(i+4));const commandIndex=values.length+4,versionIndex=commandIndex+1;
 return (await c.query('UPDATE '+d.table+' SET '+sets.join(',')+',last_command_id=$'+commandIndex+',version=version+1 WHERE company_id=$1 AND asset_id=$2 AND '+d.key+'=$3 AND version=$'+versionIndex+' RETURNING '+projection(d),[...args,...values,v.commandId,v.expectedVersion])).rows[0]??null;
}
