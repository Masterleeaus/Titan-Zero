import {timestamp} from './validation.mjs';
import {rowScope} from './snapshot.mjs';
export const eventKinds=['job_created','job_completed','quote_created','quote_sent','visit_arrived','visit_completed','invoice_created','invoice_issued','payment_recorded'];
const links={job_created:'job',job_completed:'job',quote_created:'quote',quote_sent:'quote',visit_arrived:'job',visit_completed:'job',invoice_created:'invoice',invoice_issued:'invoice',payment_recorded:'invoice'};
export function activityKind(k){if(k!=='all'&&!eventKinds.includes(k))throw TypeError('Invalid activity kind');return k;}
export function activityDays(n){if(![7,14,30].includes(n))throw TypeError('Invalid activity range');return n;}
export function activityRow(r,co,observed,days){
 rowScope(r,co);if(!eventKinds.includes(r.kind)||r.linkKind!==links[r.kind])throw Error('Invalid activity kind');
 const at=timestamp(r.at),t=Date.parse(at),end=Date.parse(observed);
 if(t>end||t<end-days*86400000)throw Error('Activity outside window');
 return {companyId:r.companyId,id:r.id,kind:r.kind,title:r.title,linkKind:r.linkKind,linkId:r.linkId,at};
}
