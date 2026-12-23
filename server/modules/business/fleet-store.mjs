// #1154: native fleet capture and read projection. Vehicle ID is the #1153
// serialized asset ID, never a separate fleet identity. Use businessHandler/withTenant.
import { whole,isoDay,isoInstant,summariseFuel,serviceDue,renewalDue } from './fleet-metrics.mjs';
import { unchangedBusinessRow } from './business-mutation-result.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(v){if(typeof v!=='string'||!UUID.test(v))throw new TypeError('Invalid identifier');return v.toLowerCase();}
function strict(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw new TypeError('Invalid fleet input');}
function km(v){return v===null?null:whole(v,0,10000000);}
function serviceType(v){if(typeof v!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(v))throw new TypeError('Invalid service type');return v;}
const FUEL='id,company_id AS "companyId",asset_id AS "assetId",to_char(filled_at AT TIME ZONE \'UTC\',\'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS "filledAt",odometer_km AS "odometerKm",fuel_ml AS "fuelMl",full_tank AS "isFullTank",odometer_suspect AS "odometerSuspect"';
const SERVICE='id,company_id AS "companyId",asset_id AS "assetId",serviced_on::text AS "servicedOn",service_type AS "serviceType",odometer_km AS "odometerKm",odometer_suspect AS "odometerSuspect"';
export function validateFuel(input){
 strict(input,['filledAt','odometerKm','fuelMl','isFullTank','odometerSuspect']);
 if(typeof input.isFullTank!=='boolean'||typeof input.odometerSuspect!=='boolean')throw new TypeError('Invalid fuel flags');
 return {filledAt:isoInstant(input.filledAt),odometerKm:km(input.odometerKm),fuelMl:whole(input.fuelMl,1,1000000),isFullTank:input.isFullTank,odometerSuspect:input.odometerSuspect};
}
export function validateServiceRecord(input){
 strict(input,['servicedOn','serviceType','odometerKm','odometerSuspect']);
 if(typeof input.odometerSuspect!=='boolean')throw new TypeError('Invalid service flag');
 return {servicedOn:isoDay(input.servicedOn),serviceType:serviceType(input.serviceType),odometerKm:km(input.odometerKm),odometerSuspect:input.odometerSuspect};
}
async function vehicle(client,co,asset,lock=false){
 return (await client.query('SELECT id,company_id AS "companyId",name,lifecycle_state AS "lifecycleState",condition_state AS "conditionState" FROM public.business_assets WHERE company_id=$1 AND id=$2 AND asset_type=\'vehicle\''+(lock?' FOR UPDATE':''),[co,asset])).rows[0]??null;
}
// Capture-only: no expense or automatic maintenance release. The vehicle lock
// serializes captures; exact replay matches the persisted canonical row.
async function append(client,co,asset,key,v,kind){
 co=id(co);asset=id(asset);key=id(key);
 const car=await vehicle(client,co,asset,true);if(!car)return null;
 const fuel=kind==='fuel',table=fuel?'public.business_vehicle_fuel':'public.business_vehicle_service',select=fuel?FUEL:SERVICE;
 const old=(await client.query('SELECT '+select+' FROM '+table+' WHERE company_id=$1 AND asset_id=$2 AND id=$3',[co,asset,key])).rows[0];
 if(old)return Object.keys(v).every(k=>old[k]===v[k])?unchangedBusinessRow(old):null;
 if(['retired','lost'].includes(car.lifecycleState))return null;
 const cols=fuel?'filled_at,odometer_km,fuel_ml,full_tank,odometer_suspect':'serviced_on,service_type,odometer_km,odometer_suspect';
 const values=fuel?[v.filledAt,v.odometerKm,v.fuelMl,v.isFullTank,v.odometerSuspect]:[v.servicedOn,v.serviceType,v.odometerKm,v.odometerSuspect];
 const binds=fuel?'$4,$5,$6,$7,$8':'$4,$5,$6,$7';
 return (await client.query('INSERT INTO '+table+'(company_id,asset_id,id,'+cols+') VALUES($1,$2,$3,'+binds+') ON CONFLICT DO NOTHING RETURNING '+select,[co,asset,key,...values])).rows[0]??null;
}
export function recordFuel(client,co,asset,key,input){return append(client,co,asset,key,validateFuel(input),'fuel');}
export function recordService(client,co,asset,key,input){return append(client,co,asset,key,validateServiceRecord(input),'service');}
export async function readFleetOverview(client,companyId,assetId,today){
 const co=id(companyId),asset=id(assetId);isoDay(today);
 const car=await vehicle(client,co,asset);if(!car)return null;
 const args=[co,asset,today];
 // Latest 500 fuel records: explicitly bounded window, not a lifetime total.
 const fuel=(await client.query('SELECT '+FUEL+' FROM public.business_vehicle_fuel WHERE company_id=$1 AND asset_id=$2 AND filled_at < ($3::date + 1)::timestamp AT TIME ZONE \'UTC\' ORDER BY filled_at DESC,id LIMIT 500',args)).rows;
 const schedules=(await client.query('SELECT service_type AS "serviceType",interval_km AS "intervalKm",interval_months AS "intervalMonths",active AS "isActive" FROM public.business_vehicle_schedules WHERE company_id=$1 AND asset_id=$2 ORDER BY service_type LIMIT 100',[co,asset])).rows;
 // Latest non-suspect service day per type: preserve disagreement rather than
 // choosing the largest odometer reading. Calendar evidence remains usable.
 const records=(await client.query(`SELECT DISTINCT ON (service_type)
 service_type AS "serviceType",serviced_on::text AS "servicedOn",
 CASE WHEN count(DISTINCT odometer_km)>1 THEN NULL ELSE max(odometer_km) END AS "odometerKm",
 false AS "odometerSuspect",count(DISTINCT odometer_km)>1 AS "odometerConflict"
 FROM public.business_vehicle_service WHERE company_id=$1 AND asset_id=$2 AND serviced_on <= $3::date AND NOT odometer_suspect
 GROUP BY service_type,serviced_on ORDER BY service_type,serviced_on DESC LIMIT 500`,args)).rows;
 const renewals=(await client.query('SELECT renewal_type AS "renewalType",due_on::text AS "dueOn",active AS "isActive" FROM public.business_vehicle_renewals WHERE company_id=$1 AND asset_id=$2 ORDER BY renewal_type LIMIT 100',[co,asset])).rows;
 // Fuel and service observations are not a dispatch authorization. Choose
 // the latest verified observation; a same-day disagreement is unknown.
 const observations=[...fuel.filter(r=>!r.odometerSuspect&&r.odometerKm!==null).map(r=>({day:r.filledAt.slice(0,10),km:r.odometerKm})),...records.filter(r=>r.odometerKm!==null||r.odometerConflict===true).map(r=>({day:r.servicedOn,km:r.odometerKm,conflict:r.odometerConflict===true}))].sort((a,b)=>b.day.localeCompare(a.day));
 const latest=observations[0],currentOdometerKm=latest&&observations.filter(x=>x.day===latest.day).every(x=>!x.conflict&&x.km===latest.km)?latest.km:null;
 return {asset:car,asOf:today,currentOdometerKm,fuel:summariseFuel(fuel),fuelHistoryLimit:500,serviceDues:schedules.map(schedule=>serviceDue({schedule,records,currentOdometerKm,today})),renewalDues:renewals.map(renewal=>({...renewal,...renewalDue({renewal,today})})),dispatchAuthority:false};
}
