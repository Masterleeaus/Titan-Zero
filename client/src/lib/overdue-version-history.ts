import {OVERDUE_TASK_PATH,checkedOverdueTask,type OverdueTaskView,type ReviewTaskId} from './overdue-task-settings.ts';
export const overdueVersionsPath=OVERDUE_TASK_PATH+'/versions';
const versionPattern=/^1\.0\.(0|[1-9][0-9]{0,8})$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function fail():never{throw Error('Saved configuration could not be verified. Reload settings.');}
export type OverdueVersion={version:string;minimumCount:number;createdAt:string};
/** Saved conditions of a review Smart Task, newest first. The task id defaults to the overdue invoice check. */
export function checkedOverdueVersions(payload:unknown,current:OverdueTaskView,taskId:ReviewTaskId='overdue-invoice-check'):OverdueVersion[]{
 if(!object(payload)||!object(payload.data))return fail();
 const d=payload.data;
 if(d.companyId!==current.companyId||d.taskId!==taskId||current.taskId!==taskId||d.revision!==current.revision||d.currentVersion!==current.version||!Array.isArray(d.versions)||d.versions.length>20)return fail();
 let previous=Infinity;
 const versions=d.versions.map(v=>{
  if(!object(v)||typeof v.version!=='string'||!versionPattern.test(v.version)||typeof v.minimumCount!=='number'||!Number.isInteger(v.minimumCount)||v.minimumCount<1||v.minimumCount>1000||(v.version==='1.0.0'&&v.minimumCount!==1)||typeof v.createdAt!=='string')return fail();
  try{if(new Date(v.createdAt).toISOString()!==v.createdAt)return fail();}catch{return fail();}
  const patch=Number(v.version.split('.')[2]);if(patch>=previous)return fail();previous=patch;
  return {version:v.version,minimumCount:v.minimumCount,createdAt:v.createdAt};
 });
 if((versions[0]?.version??null)!==current.version||(versions.length&&versions[0].minimumCount!==current.minimumCount))return fail();
 return versions;
}
export function overdueRestorePayload(selected:OverdueVersion,confirmed:OverdueTaskView,fresh:OverdueTaskView){
 if(JSON.stringify(confirmed)!==JSON.stringify(fresh)||!fresh.version||fresh.revision===null||!['draft','paused'].includes(fresh.state)||
 !versionPattern.test(selected.version)||Number(selected.version.split('.')[2])>=Number(fresh.version.split('.')[2]))return fail();
 return {version:selected.version,expectedRevision:fresh.revision,confirmed:true as const};
}
export function checkedOverdueRestore(payload:unknown,previous:OverdueTaskView,selected:OverdueVersion,taskId:ReviewTaskId='overdue-invoice-check'){
 const current=checkedOverdueTask(payload,previous.companyId,taskId);
 if(!previous.version||previous.revision===null||current.revision!==previous.revision+1||current.version!=='1.0.'+(Number(previous.version.split('.')[2])+1)||
 current.state!==previous.state||current.minimumCount!==selected.minimumCount||current.scheduleRegistered)return fail();
 return current;
}
