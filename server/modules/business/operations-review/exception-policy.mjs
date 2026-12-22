import {exactCount,timestamp} from './validation.mjs';
import {rowScope} from './snapshot.mjs';
export const buckets=[
 {key:'completed_unbilled',severity:'high',kind:'job'},
 {key:'invoice_overdue',severity:'high',kind:'invoice'},
 {key:'visit_past_scheduled',severity:'high',kind:'job'},
 {key:'visit_unassigned',severity:'review',kind:'job'},
 {key:'open_job_no_visit',severity:'review',kind:'job'},
 {key:'quote_past_expiry',severity:'review',kind:'quote'},
 {key:'quote_expiring',severity:'review',kind:'quote'},
 {key:'invoice_draft',severity:'review',kind:'invoice'}
];
export function bucket(key){const b=buckets.find(x=>x.key===key);if(!b)throw TypeError('Invalid exception bucket');return b;}
export function bucketCounts(rows){
 if(!Array.isArray(rows)||rows.length>buckets.length)throw Error('Invalid exception counts');
 const counts=new Map();for(const r of rows){bucket(r.key);if(counts.has(r.key))throw Error('Duplicate exception bucket');counts.set(r.key,exactCount(r.count));}
 return buckets.map(b=>({key:b.key,severity:b.severity,count:counts.get(b.key)??0}));
}
export function exceptionRow(r,co,key){
 rowScope(r,co);const b=bucket(key);
 if(r.bucket!==key||r.linkKind!==b.kind||typeof r.status!=='string'||r.status.length>40)throw Error('Exception scope mismatch');
 return {companyId:r.companyId,id:r.id,bucket:key,linkKind:r.linkKind,linkId:r.linkId,title:r.title,status:r.status,at:r.at==null?null:timestamp(r.at)};
}
