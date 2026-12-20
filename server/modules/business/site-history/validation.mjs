const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const id=v=>typeof v==='string'&&UUID.test(v);
export function ids(...v){if(!v.every(id))throw TypeError('Invalid site identity');}
export function text(v,max){if(typeof v!=='string'||!v.trim()||v.trim().length>max||Array.from(v).some(c=>{const n=c.charCodeAt(0);return n===127||(n<32&&n!==9&&n!==10&&n!==13);}))throw TypeError('Invalid site text');return v.trim();}
export function revision(v){if(typeof v!=='string'||v.length>40||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::?\d{2})?$/.test(v)||!Number.isFinite(Date.parse(v)))throw TypeError('Invalid revision');return v;}
export const statuses=['open','monitoring','resolved','referred'],severities=['minor','moderate','major','critical'],conditions=['good','fair','poor','critical','not_assessed'];
export function enumValue(v,values){if(!values.includes(v))throw TypeError('Invalid site value');return v;}
export function paging(input={}){const {offset=0,limit=30}=input;if(!Number.isInteger(offset)||offset<0||offset>100000||!Number.isInteger(limit)||limit<1||limit>100)throw TypeError('Invalid site page');return {offset,limit};}
export function date(v){if(!(v instanceof Date)||!Number.isFinite(v.getTime()))throw Error('Invalid site timestamp');return v.toISOString();}
