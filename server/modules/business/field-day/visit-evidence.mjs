import {uuid,statuses,jobStatuses,instant,iso} from './validation.mjs';
import {intersection} from './day-window.mjs';
export function validateVisits(rows,co,actor,window){
 if(!Array.isArray(rows)||rows.length>200)throw RangeError('Day exceeds supported visit limit');
 const seen=new Set();return rows.map(v=>{
  if(!v||!uuid(v.id)||!uuid(v.jobId)||v.companyId!==co||v.assignedUserId!==actor||seen.has(v.id)||typeof v.title!=='string'||!statuses.includes(v.status)||!jobStatuses.includes(v.jobStatus))throw Error('Invalid assigned visit evidence');
  seen.add(v.id);const a=instant(v.scheduledStart),b=instant(v.scheduledEnd),arrived=v.arrivedAt==null?null:instant(v.arrivedAt),completed=v.completedAt==null?null:instant(v.completedAt);
  const scheduled=b>a?intersection(a===b?v.scheduledStart:iso(a),iso(b),window):null;
  const dayStart=instant(window.start),dayEnd=instant(window.end);
  const inDay=n=>n!==null&&n>=dayStart&&n<dayEnd;
  if(!scheduled&&!inDay(arrived)&&!inDay(completed)&&!(a>=dayStart&&a<dayEnd))throw Error('Visit outside day scope');
  const recordedInterval=arrived!==null&&completed!==null&&completed>=arrived?intersection(iso(arrived),iso(completed),window):null;
  const evidenceIssue=(v.status==='completed'&&(arrived===null||completed===null||completed<arrived))||(v.status==='arrived'&&arrived===null)||(v.status==='in_progress'&&arrived===null)||b<=a;
  return {id:v.id,jobId:v.jobId,companyId:co,assignedUserId:actor,title:v.title,status:v.status,jobStatus:v.jobStatus,scheduledStart:iso(a),scheduledEnd:iso(b),arrivedAt:arrived===null?null:iso(arrived),completedAt:completed===null?null:iso(completed),scheduled,recordedInterval,evidenceIssue};
 });
}
