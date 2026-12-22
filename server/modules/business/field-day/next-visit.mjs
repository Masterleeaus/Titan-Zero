import {instant} from './validation.mjs';
// Donor visit-hero priority adapted to canonical visit lifecycle; no implied start/complete.
export function nextVisit(visits,observedAt,window){
 const now=instant(observedAt),end=instant(window.end);if(now>=end)return null;
 const priority=v=>v.status==='arrived'||v.status==='in_progress'?0:instant(v.scheduledStart)<now?1:2;
 const pending=visits.filter(v=>v.scheduled&&['scheduled','arrived','in_progress'].includes(v.status)&&!['cancelled','completed'].includes(v.jobStatus));
 return [...pending].sort((a,b)=>priority(a)-priority(b)||instant(a.scheduledStart)-instant(b.scheduledStart)||a.id.localeCompare(b.id))[0]??null;
}
