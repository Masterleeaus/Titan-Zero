// Original native projection shared by hosted quote creation and an unmounted local estimate preview.
// This module has no persistence, authentication, approval, sending or payment authority.
import {calculateMultiline} from './multiline-money.mjs';
import {snapshotServicePrice} from './service-pricing.mjs';
import {isServiceLabel} from './service-label.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=v=>typeof v==='string'&&UUID.test(v);
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;

export function buildMultilineQuoteProjection(co,rows,lines,discountBps){
 const services=new Map(rows.map(s=>[s.id,s]));
 const prices=[],facts=[];
 let currency=null;
 for(const l of lines){
  const s=services.get(l.serviceId);if(!s)return null;
  const p=snapshotServicePrice(co,s,l.durationMinutes);
  if(!whole(s.version,1,2147483647)||!isServiceLabel(s.name))throw Error('Quote requires verified totals and currency');
  if(currency!==null&&currency!==p.currency)throw Error('Quote requires verified totals and currency');
  currency=p.currency;
  prices.push({ref:l.id,companyId:co,currency,version:'quote-v1',unitMinor:p.subtotalCents,taxMode:l.taxBps===0?'exempt':'exclusive',taxBps:l.taxBps});
  facts.push({...l,serviceVersion:s.version,serviceName:s.name,pricingMode:p.pricingMode,rateCents:p.rateCents});
 }
 const amounts=calculateMultiline({companyId:co,currency,pricingVersion:'quote-v1'},{companyId:co,currency,pricingVersion:'quote-v1',prices,lines:lines.map(l=>({id:l.id,priceRef:l.id,quantity:l.quantity,discountBps:l.discountBps})),discountBps:discountBps});
 const snapshot={version:1,discountBps:discountBps,lines:facts.map((l,n)=>({...l,...amounts.lines[n]}))};
 return {currency,amounts,snapshot};
}

function invalid(){throw TypeError('Invalid local quote preview');}
function record(value,keys){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype)invalid();
 const desc=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(desc).length!==keys.length||!keys.every(k=>desc[k]?.enumerable&&Object.hasOwn(desc[k],'value')))invalid();
 return value;
}
function array(value,max){
 if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length<1||value.length>max)invalid();
 const desc=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(desc).length!==value.length+1)invalid();
 return Array.from({length:value.length},(_,n)=>{
  if(!desc[n]?.enumerable||!Object.hasOwn(desc[n],'value'))invalid();
  return desc[n].value;
 });
}

/** Estimate only using a caller-owned local catalogue snapshot; not a hosted quote or authorization. */
export function previewLocalMultilineQuote(companyId,catalogue,request){
 if(!id(companyId))invalid();
 const co=companyId.toLowerCase();
 record(catalogue,['companyId','currency','services']);
 record(request,['discountBps','lines']);
 if(catalogue.companyId!==co||typeof catalogue.currency!=='string'||!/^[A-Z]{3}$/.test(catalogue.currency)||!whole(request.discountBps,0,10000))invalid();
 const rowIds=new Set(), rows=array(catalogue.services,200).map(s=>{
  record(s,['id','companyId','name','pricingMode','rateCents','currency','active','version']);
  if(!id(s.id)||s.id!==s.id.toLowerCase()||rowIds.has(s.id)||s.companyId!==co||s.currency!==catalogue.currency||!whole(s.version,1,2147483647))invalid();
  rowIds.add(s.id);
  return s;
 });
 const byId=new Map(rows.map(s=>[s.id,s])), seen=new Set();
 const lines=array(request.lines,200).map(l=>{
  record(l,['id','serviceId','serviceVersion','durationMinutes','quantity','discountBps','taxBps']);
  if(!id(l.id)||!id(l.serviceId)||seen.has(l.id.toLowerCase())||!whole(l.serviceVersion,1,2147483647)||!whole(l.durationMinutes,5,480)||!whole(l.quantity,1,1000000)||!whole(l.discountBps,0,10000)||!whole(l.taxBps,0,10000))invalid();
  const serviceId=l.serviceId.toLowerCase(),s=byId.get(serviceId);
  if(!s||s.active!==true||s.version!==l.serviceVersion)invalid();
  const lineId=l.id.toLowerCase();seen.add(lineId);
  return {id:lineId,serviceId,durationMinutes:l.durationMinutes,quantity:l.quantity,discountBps:l.discountBps,taxBps:l.taxBps};
 });
 const result=buildMultilineQuoteProjection(co,rows,lines,request.discountBps);
 if(!result||result.currency!==catalogue.currency)invalid();
 const {currency,amounts,snapshot}=result;
 return {kind:'local-estimate-preview',currency,subtotalCents:amounts.subtotalMinor,taxCents:amounts.taxMinor,totalCents:amounts.totalMinor,multilineSnapshot:snapshot};
}
