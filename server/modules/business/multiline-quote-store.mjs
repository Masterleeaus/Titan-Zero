// #876: one estimate, one tenant transaction, one creation-key namespace.
import {calculateMultiline} from './multiline-money.mjs';
import {snapshotServicePrice} from './service-pricing.mjs';
import {quoteProjection} from './quote-create-store.mjs';
import {isServiceLabel} from './service-label.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=v=>typeof v==='string'&&UUID.test(v);
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const fields=new Set(['clientId','propertyId','creationKey','notes','expiresAt','discountBps','lines']);
const lineFields=new Set(['id','serviceId','durationMinutes','quantity','discountBps','taxBps']);
function normalize(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!fields.has(k)))throw TypeError('Invalid multiline quote request');
 const {clientId,propertyId=null,creationKey,notes=null,expiresAt=null,discountBps,lines}=input;
 if(!id(clientId)||(propertyId!==null&&!id(propertyId))||typeof creationKey!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(creationKey)||creationKey.startsWith('booking_')||!whole(discountBps,0,10000)||!Array.isArray(lines)||lines.length<1||lines.length>200||(notes!==null&&(typeof notes!=='string'||notes.length>4000))||(expiresAt!==null&&(!(expiresAt instanceof Date)||!Number.isFinite(expiresAt.getTime()))))throw TypeError('Invalid multiline quote request');
 const seen=new Set();
 const normalized=Array.from(lines,l=>{
  if(!l||typeof l!=='object'||Array.isArray(l)||Object.keys(l).some(k=>!lineFields.has(k))||!id(l.id)||seen.has(l.id.toLowerCase())||!id(l.serviceId)||!whole(l.durationMinutes,5,480)||!whole(l.quantity,1,1000000)||!whole(l.discountBps,0,10000)||!whole(l.taxBps,0,10000))throw TypeError('Invalid quote line');
  const lineId=l.id.toLowerCase();seen.add(lineId);
  return {id:lineId,serviceId:l.serviceId.toLowerCase(),durationMinutes:l.durationMinutes,quantity:l.quantity,discountBps:l.discountBps,taxBps:l.taxBps};
 });
 return {clientId:clientId.toLowerCase(),propertyId:propertyId?.toLowerCase()??null,creationKey,notes:notes?.trim()||null,expiresAt,discountBps,lines:normalized};
}
function sameRequest(q,i){
 const s=q.multilineSnapshot;
 return !!s&&q.clientId===i.clientId&&q.propertyId===i.propertyId&&q.notes===i.notes&&(q.expiresAt==null?null:new Date(q.expiresAt).getTime())===(i.expiresAt?.getTime()??null)&&s.discountBps===i.discountBps&&Array.isArray(s.lines)&&s.lines.length===i.lines.length&&s.lines.every((l,n)=>Object.keys(i.lines[n]).every(k=>l[k]===i.lines[n][k]));
}
export async function createMultilineQuote(c,co,input){
 if(!id(co))throw TypeError('Invalid company');
 co=co.toLowerCase();const i=normalize(input);
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[co+':quote:'+i.creationKey]);
 const existing=(await c.query('SELECT '+quoteProjection+' FROM estimates WHERE company_id=$1 AND creation_key=$2',[co,i.creationKey])).rows[0];
 if(existing){if(!sameRequest(existing,i))throw Error('Quote creation key conflict');return {created:false,quote:existing};}
 const customer=(await c.query('SELECT id,now() AS "transactionTime" FROM clients WHERE company_id=$1 AND id=$2 FOR KEY SHARE',[co,i.clientId])).rows[0];
 if(!customer)return null;
 if(i.expiresAt&&i.expiresAt<=customer.transactionTime)throw Error('Quote already expired');
 if(i.propertyId&&!(await c.query('SELECT id FROM properties WHERE company_id=$1 AND client_id=$2 AND id=$3 FOR KEY SHARE',[co,i.clientId,i.propertyId])).rows[0])return null;
 // Lock catalogue rows in deterministic ID order, with no caller-supplied rate/currency/version.
 const ids=[...new Set(i.lines.map(l=>l.serviceId))].sort();
 const rows=(await c.query('SELECT id,company_id AS "companyId",name,pricing_mode AS "pricingMode",rate_cents AS "rateCents",currency,active,version FROM business_services WHERE company_id=$1 AND id=ANY($2::uuid[]) AND active ORDER BY id FOR SHARE',[co,ids])).rows;
 if(rows.length!==ids.length)return null;
 const services=new Map(rows.map(s=>[s.id,s]));
 const prices=[],facts=[];
 let currency=null;
 for(const l of i.lines){
  const s=services.get(l.serviceId);if(!s)return null;
  const p=snapshotServicePrice(co,s,l.durationMinutes);
  if(!whole(s.version,1,2147483647)||!isServiceLabel(s.name))throw Error('Quote requires verified totals and currency');
  if(currency!==null&&currency!==p.currency)throw Error('Quote requires verified totals and currency');
  currency=p.currency;
  prices.push({ref:l.id,companyId:co,currency,version:'quote-v1',unitMinor:p.subtotalCents,taxMode:l.taxBps===0?'exempt':'exclusive',taxBps:l.taxBps});
  facts.push({...l,serviceVersion:s.version,serviceName:s.name,pricingMode:p.pricingMode,rateCents:p.rateCents});
 }
 const amounts=calculateMultiline({companyId:co,currency,pricingVersion:'quote-v1'},{companyId:co,currency,pricingVersion:'quote-v1',prices,lines:i.lines.map(l=>({id:l.id,priceRef:l.id,quantity:l.quantity,discountBps:l.discountBps})),discountBps:i.discountBps});
 const snapshot={version:1,discountBps:i.discountBps,lines:facts.map((l,n)=>({...l,...amounts.lines[n]}))};
 const r=await c.query('INSERT INTO estimates(company_id,client_id,property_id,creation_key,currency,subtotal_cents,tax_cents,total_cents,notes,expires_at,multiline_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) RETURNING '+quoteProjection,[co,i.clientId,i.propertyId,i.creationKey,currency,amounts.subtotalMinor,amounts.taxMinor,amounts.totalMinor,i.notes,i.expiresAt,JSON.stringify(snapshot)]);
 if(r.rows.length!==1)throw Error('Quote creation failed');
 return {created:true,quote:r.rows[0]};
}
