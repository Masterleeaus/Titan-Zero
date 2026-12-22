import {ids,integer,pick,text,timestamp,nullableTime} from './validation.mjs';
import {scoped} from './scope.mjs';
import {states,actions} from './review-policy.mjs';
export function reviewRow(r,co,j,id){
 if(!r)return null;scoped(r,co,j);if(r.captureId!==id)throw Error('Review parent mismatch');ids(r.captureId);integer(r.version,1,2147483647);
 const state=pick(r.state,states.slice(1)),action=pick(r.action,actions);
 if(({snooze:'snoozed',dismiss:'dismissed',confirm:'confirmed',revise:'confirmed',resolve:'resolved'})[action]!==state)throw Error('Invalid review state');
 const title=r.title==null?null:text(r.title,500),dueAt=nullableTime(r.dueAt),snoozedUntil=nullableTime(r.snoozedUntil);
 if(['confirmed','resolved'].includes(state)?!title||snoozedUntil!==null:state==='snoozed'?title!==null||dueAt!==null||snoozedUntil===null:title!==null||dueAt!==null||snoozedUntil!==null)throw Error('Invalid review projection');
 return {...r,state,action,title,dueAt,snoozedUntil,reason:text(r.reason,2000),recordedAt:timestamp(r.recordedAt)};
}
export function reviewStatus(review,now){
 const at=Date.parse(timestamp(now)),state=review?.state??'pending';
 return {state,version:review?.version??0,reviewDue:state==='pending'||state==='snoozed'&&Date.parse(review.snoozedUntil)<=at,commitmentOpen:state==='confirmed',overdue:state==='confirmed'&&review.dueAt!==null&&Date.parse(review.dueAt)<at,automaticActionAuthorized:false};
}
