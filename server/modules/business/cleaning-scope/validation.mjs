const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function ids(...values){if(!values.every(v=>typeof v==='string'&&uuid.test(v)))throw TypeError('Invalid cleaning scope identity');}
export function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw RangeError('Invalid cleaning scope number');return v;}
export function text(v,max){if(typeof v!=='string'||!v.trim()||v.trim().length>max||Array.from(v).some(c=>c.charCodeAt(0)<32&&!['\n','\t'].includes(c)))throw TypeError('Invalid cleaning scope text');return v.trim();}
export function choice(v,values){if(!values.includes(v))throw TypeError('Invalid cleaning scope option');return v;}
export function keys(v,expected){if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).length!==expected.length||!expected.every(k=>Object.hasOwn(v,k)))throw TypeError('Invalid cleaning scope record');}
export function array(v,min,max){if(!Array.isArray(v)||v.length<min||v.length>max)throw TypeError('Invalid cleaning scope list');return v;}
export const tiers=['budget','standard','premium'];
export const frequencies=['once','weekly','fortnightly','monthly'];
export const units=['task','room','item','sqm'];
export const inclusion=['none_needed','customer_supplied','included','billed_separately'];
export const categories=['regular','deep','bond','commercial'];
