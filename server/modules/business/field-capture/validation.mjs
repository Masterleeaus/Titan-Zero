export const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function ids(...v){if(!v.every(uuid))throw TypeError('Invalid capture identity');}
export function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw TypeError('Invalid capture integer');return v;}
export function text(v,max,original=false){
 if(typeof v!=='string'||!v.trim()||v.length>max||Array.from(v).some(c=>{const n=c.charCodeAt(0);return n===127||(n<32&&![9,10,13].includes(n));}))throw TypeError('Invalid capture text');
 return original?v:v.trim();
}
export function pick(v,values){if(!values.includes(v))throw TypeError('Invalid capture option');return v;}
export function timestamp(v){
 if(v instanceof Date&&Number.isFinite(v.getTime()))return v.toISOString();
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)||!Number.isFinite(Date.parse(v)))throw TypeError('Explicit timestamp required');
 // Date.parse alone normalizes impossible dates.
 const day=v.slice(0,10);if(new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)throw TypeError('Invalid date');
 return new Date(v).toISOString();
}
export const nullableTime=v=>v==null?null:timestamp(v);
