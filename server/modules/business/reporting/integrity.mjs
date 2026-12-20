const uid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId=v=>typeof v==='string'&&uid.test(v);
export const isCurrency=v=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
export function requireId(v){if(!isId(v))throw TypeError('Invalid report scope');return v;}
export function count(v){
 if(typeof v!=='string'||!/^(0|[1-9][0-9]*)$/.test(v))throw Error('Invalid report aggregate');
 const n=Number(v);if(!Number.isSafeInteger(n))throw Error('Report aggregate exceeds supported range');return n;
}
export function sum(values){let total=0;for(const v of values){if(!Number.isSafeInteger(v))throw Error('Invalid report value');total+=v;if(!Number.isSafeInteger(total))throw Error('Report sum exceeds supported range');}return total;}
export function observedAt(v){if(!(v instanceof Date)||!Number.isFinite(v.getTime()))throw Error('Invalid report observation time');return v.toISOString();}
export function scopedResult(rows,co,limit){
 if(!Array.isArray(rows)||rows.length>limit+1)throw Error('Invalid report snapshot');
 const seen=new Set();for(const row of rows){if(row.companyId!==co||!isId(row.id)||seen.has(row.id))throw Error('Report row scope mismatch');seen.add(row.id);}return rows;
}
