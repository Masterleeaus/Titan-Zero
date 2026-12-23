/** Native procurement boundary: fixed scale quantities, explicit IDs, bounded user input. */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const id=v=>typeof v==='string'&&uuid.test(v);
export function requireIds(...values){if(!values.every(id))throw TypeError('Invalid procurement identity');}
export function cleanText(v,max,nullable=false){
 if(nullable&&(v===null||v===undefined||v===''))return null;
 if(typeof v!=='string'||!v.trim()||v.trim().length>max||Array.from(v).some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127))throw TypeError('Invalid procurement text');
 return v.trim();
}
export function quantity(v,positive=false){
 if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,3})?$/.test(v))throw TypeError('Invalid quantity');
 const [whole,fraction='']=v.split('.');const milli=Number(whole)*1000+Number(fraction.padEnd(3,'0'));
 if(!Number.isSafeInteger(milli)||(positive&&milli===0))throw TypeError('Invalid quantity');
 return milli;
}
export function quantityText(milli){
 if(!Number.isSafeInteger(milli)||milli<0||milli>999999999999)throw TypeError('Invalid quantity');
 return String(Math.floor(milli/1000))+'.'+String(milli%1000).padStart(3,'0');
}
export function cents(v){if(!Number.isSafeInteger(v)||v<0||v>2147483647)throw TypeError('Invalid amount');return v;}
export function page(input={}){
 const {search='',limit=50,offset=0}=input;
 if(typeof search!=='string'||search.length>100||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>100000)throw TypeError('Invalid procurement page');
 return {search:search.trim(),limit,offset};
}
export function stamp(v){
 if(typeof v!=='string'||v.length>40||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::?\d{2})?$/.test(v)||!Number.isFinite(Date.parse(v)))throw TypeError('Invalid revision');
 return v;
}
export function dateOnly(v){
 if(v==null||v==='')return null;
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)throw TypeError('Invalid date');
 return v;
}
export const materialStatuses=Object.freeze(['needed','purchased','on_truck','not_needed']);
export const purchaseStatuses=Object.freeze(['draft','sent','received','cancelled']);
export const billStatuses=Object.freeze(['received','matched','disputed','paid']);
