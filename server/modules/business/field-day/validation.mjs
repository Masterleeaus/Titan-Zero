export const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const statuses=['scheduled','arrived','in_progress','completed','cancelled'];
export const jobStatuses=['draft','scheduled','in_progress','completed','cancelled'];
export function instant(v){if(typeof v!=='string'&&!(v instanceof Date))throw Error('Invalid field instant');const n=new Date(v).getTime();if(!Number.isFinite(n))throw Error('Invalid field instant');return n;}
export const iso=n=>new Date(n).toISOString();
export function dateKey(v){if(typeof v!=='string'||!/^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)throw TypeError('Invalid field date');return v;}
export function zone(v){if(typeof v!=='string'||v.length>80||!(/^(?:UTC|[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+)$/).test(v))throw TypeError('Invalid timezone');try{new Intl.DateTimeFormat('en-AU',{timeZone:v}).format(0);}catch{throw TypeError('Invalid timezone');}return v;}
export function validActor(v){return typeof v==='string'&&v.length>0&&v.length<=255;}
