export const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function ids(...v){if(!v.every(uuid))throw TypeError('Invalid intake identity');}
export function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw TypeError('Invalid intake number');return v;}
export function text(v,max){if(typeof v!=='string'||!v.trim()||v.trim().length>max||Array.from(v).some(c=>c.charCodeAt(0)<32&&!['\t','\n'].includes(c)))throw TypeError('Invalid intake text');return v.trim();}
export function record(v){if(!v||Object.getPrototypeOf(v)!==Object.prototype)throw TypeError('Invalid intake record');return v;}
export function keys(v,names){record(v);if(Object.keys(v).length!==names.length||!names.every(k=>Object.hasOwn(v,k)))throw TypeError('Invalid intake fields');}
export function list(v,min,max){if(!Array.isArray(v)||v.length<min||v.length>max)throw TypeError('Invalid intake list');return v;}
export function pick(v,options){if(!options.includes(v))throw TypeError('Invalid intake option');return v;}
export const categories=['regular','deep','bond','commercial'];
export const decisions=['pending','approved','declined','site_review'];
