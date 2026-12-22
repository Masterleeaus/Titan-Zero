import {instant} from './validation.mjs';
export function dayTimeline(visits,window){
 const start=instant(window.start),end=instant(window.end),events=[];
 for(const v of visits){
  if(v.scheduled)events.push({visitId:v.id,jobId:v.jobId,title:v.title,kind:'planned',at:v.scheduled.start,end:v.scheduled.end,status:v.status});
  for(const [kind,at] of [['arrival',v.arrivedAt],['completion',v.completedAt]])if(at&&instant(at)>=start&&instant(at)<end)events.push({visitId:v.id,jobId:v.jobId,title:v.title,kind,at,end:null,status:v.status});
 }
 return events.sort((a,b)=>instant(a.at)-instant(b.at)||a.visitId.localeCompare(b.visitId)||a.kind.localeCompare(b.kind));
}
