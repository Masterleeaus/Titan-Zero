export function validId(v){return typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);}
export function queryText(v){if(typeof v!=="string"||v.trim().length<2||v.trim().length>80||Array.from(v).some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))throw new TypeError("Invalid search text");return v.trim();}
export function offsetValue(v=0){if(!Number.isSafeInteger(v)||v<0||v>10000)throw new TypeError("Invalid review offset");return v;}
export function exactCount(v){if(typeof v!=="string"||!/^(0|[1-9][0-9]*)$/.test(v)||!Number.isSafeInteger(Number(v)))throw new Error("Invalid count evidence");return Number(v);}
export function timestamp(v){if(typeof v!=="string"&&!(v instanceof Date))throw new Error("Invalid event time");const d=new Date(v);if(!Number.isFinite(d.getTime()))throw new Error("Invalid event time");return d.toISOString();}
