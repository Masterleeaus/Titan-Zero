// One catalogue service per MVP quote. Caller must use an authorized withTenant transaction.
import {snapshotServicePrice} from './service-pricing.mjs';
import {isServiceLabel} from './service-label.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY=/^[A-Za-z0-9_-]{1,128}$/;
const MAX=2147483647;
const FIELDS=new Set(['clientId','propertyId','serviceId','durationMinutes','taxRateBps','creationKey','notes','expiresAt']);
const id=v=>typeof v==='string'&&UUID.test(v);
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
export const quoteProjection='id,company_id AS "companyId",client_id AS "clientId",property_id AS "propertyId",work_order_id AS "workOrderId",status,currency,subtotal_cents AS "subtotalCents",tax_cents AS "taxCents",total_cents AS "totalCents",sent_at AS "sentAt",expires_at AS "expiresAt",notes,service_id AS "serviceId",service_version AS "serviceVersion",service_name AS "serviceName",pricing_mode AS "pricingMode",rate_cents AS "rateCents",duration_minutes AS "durationMinutes",tax_rate_bps AS "taxRateBps",to_jsonb(estimates)->\'multiline_snapshot\' AS "multilineSnapshot"';
function normalized(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!FIELDS.has(k)))throw TypeError('Invalid quote request');
 const {clientId,propertyId=null,serviceId,durationMinutes,taxRateBps,creationKey,notes=null,expiresAt=null}=input;
 if(!id(clientId)||!id(serviceId)||(propertyId!==null&&!id(propertyId))||!whole(durationMinutes,5,480)||!whole(taxRateBps,0,10000)||
 typeof creationKey!=='string'||!KEY.test(creationKey)||(notes!==null&&(typeof notes!=='string'||notes.length>4000))||
 (expiresAt!==null&&(!(expiresAt instanceof Date)||!Number.isFinite(expiresAt.getTime()))))throw TypeError('Invalid quote request');
 return {clientId:clientId.toLowerCase(),propertyId:propertyId?.toLowerCase()??null,serviceId:serviceId.toLowerCase(),durationMinutes,taxRateBps,creationKey,notes:notes?.trim()||null,expiresAt};
}
export function quoteAmounts(subtotalCents,taxRateBps){
 if(!whole(subtotalCents,0,MAX)||!whole(taxRateBps,0,10000))throw RangeError('Invalid tax calculation');
 const tax=(BigInt(subtotalCents)*BigInt(taxRateBps)+5000n)/10000n;
 const total=BigInt(subtotalCents)+tax;
 if(total>BigInt(MAX))throw RangeError('Quote exceeds supported range');
 return {subtotalCents,taxCents:Number(tax),totalCents:Number(total)};
}
function sameRequest(row,input){
 return ['clientId','propertyId','serviceId','durationMinutes','taxRateBps','notes'].every(k=>row[k]===input[k])&&
 (row.expiresAt===null?null:new Date(row.expiresAt).getTime())===(input.expiresAt?.getTime()??null);
}
export async function createCatalogueQuote(c,companyId,input){
 if(!id(companyId))throw TypeError('Invalid company');
 companyId=companyId.toLowerCase();
 const i=normalized(input);
 // Serialize creation-key replays before reading the catalogue. Unique index is the final guard.
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[companyId.toLowerCase()+':quote:'+i.creationKey]);
 const existing=(await c.query('SELECT '+quoteProjection+' FROM estimates WHERE company_id=$1 AND creation_key=$2',[companyId,i.creationKey])).rows[0];
 if(existing){
  if(!sameRequest(existing,i))throw Error('Quote creation key conflict');
  return {created:false,quote:existing};
 }
 const customer=(await c.query('SELECT id,now() AS "transactionTime" FROM clients WHERE company_id=$1 AND id=$2 FOR KEY SHARE',[companyId,i.clientId])).rows[0];
 if(!customer)return null;
 if(i.expiresAt&&i.expiresAt<=customer.transactionTime)throw Error('Quote already expired');
 if(i.propertyId){
  const property=(await c.query('SELECT id FROM properties WHERE company_id=$1 AND client_id=$2 AND id=$3 FOR KEY SHARE',[companyId,i.clientId,i.propertyId])).rows[0];
  if(!property)return null;
 }
 const service=(await c.query('SELECT id,company_id AS "companyId",name,pricing_mode AS "pricingMode",rate_cents AS "rateCents",currency,active,version FROM business_services WHERE company_id=$1 AND id=$2 AND active FOR SHARE',[companyId,i.serviceId])).rows[0];
 if(!service)return null;
 const snapshot=snapshotServicePrice(companyId,service,i.durationMinutes);
 // Persist only verified versioned catalogue evidence, matching multiline quote creation.
 if(!whole(service.version,1,MAX)||!isServiceLabel(service.name))throw Error('Quote requires verified totals and currency');
 const amounts=quoteAmounts(snapshot.subtotalCents,i.taxRateBps);
 const result=await c.query('INSERT INTO estimates(company_id,client_id,property_id,service_id,service_version,service_name,pricing_mode,rate_cents,duration_minutes,tax_rate_bps,creation_key,currency,subtotal_cents,tax_cents,total_cents,notes,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING '+quoteProjection,
 [companyId,i.clientId,i.propertyId,snapshot.serviceId,service.version,service.name,snapshot.pricingMode,snapshot.rateCents,snapshot.durationMinutes,i.taxRateBps,i.creationKey,snapshot.currency,amounts.subtotalCents,amounts.taxCents,amounts.totalCents,i.notes,i.expiresAt]);
 if(result.rows.length!==1)throw Error('Quote creation failed');
 return {created:true,quote:result.rows[0]};
}
