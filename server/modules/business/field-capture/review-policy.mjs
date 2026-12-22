import {integer,pick,text,timestamp,nullableTime} from './validation.mjs';
import {conflict} from './scope.mjs';
export const actions=['snooze','dismiss','confirm','revise','resolve'];
export const states=['pending','snoozed','dismissed','confirmed','resolved'];
export function reviewInput(v){
 const action=pick(v.action,actions),expectedVersion=integer(v.expectedVersion,0,2147483646),reason=text(v.reason,2000);
 const title=v.title==null?null:text(v.title,500),dueAt=nullableTime(v.dueAt);
 if(['confirm','revise'].includes(action)?title===null:title!==null||dueAt!==null)throw TypeError('Invalid review fields');
 return {action,expectedVersion,reason,title,dueAt};
}
export function planReview(previous,input,observedAt){
 const v=reviewInput(input),now=timestamp(observedAt),state=previous?.state??'pending',version=previous?.version??0;
 if(version!==v.expectedVersion)conflict();
 const permitted={pending:['snooze','dismiss','confirm'],snoozed:['dismiss','confirm'],confirmed:['revise','resolve'],dismissed:[],resolved:[]};
 if(!permitted[state]?.includes(v.action))conflict();
 const base={version:version+1,action:v.action,reason:v.reason,title:null,dueAt:null,snoozedUntil:null};
 if(v.action==='snooze')return {...base,state:'snoozed',snoozedUntil:new Date(Date.parse(now)+86400000).toISOString()};
 if(v.action==='dismiss')return {...base,state:'dismissed'};
 if(v.action==='resolve')return {...base,state:'resolved',title:previous.title,dueAt:previous.dueAt};
 return {...base,state:'confirmed',title:v.title,dueAt:v.dueAt};
}
export function sameReview(row,input,actor){const v=reviewInput(input);return row.actorId===actor&&row.version===v.expectedVersion+1&&row.action===v.action&&row.reason===v.reason&&(!['confirm','revise'].includes(v.action)||(row.title===v.title&&row.dueAt===v.dueAt));}
