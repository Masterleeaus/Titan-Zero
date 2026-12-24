// Candidate client contract for #1153/#1154. No transport or local authority.
export type ExtensionScope = { companyId: string; actorId: string };
export const returnConditions = ['unknown','new','good','fair','poor','damaged','unserviceable'] as const;
export type ReturnCondition = typeof returnConditions[number];
export type IssueAttempt = {kind:'issue';body:{id:string;jobId:string;visitId:string|null;expectedVersion:number}};
export type ReturnAttempt = {kind:'return';body:{id:string;commandId:string;expectedVersion:number;conditionState:ReturnCondition}};
export type ScheduleAttempt = {kind:'schedule';body:{serviceType:string;intervalKm:number|null;intervalMonths:number|null;isActive:boolean;expectedVersion:number;commandId:string}};
export type RenewalAttempt = {kind:'renewal';body:{renewalType:string;dueOn:string;isActive:boolean;expectedVersion:number;commandId:string}};
export type CustodyAttempt = IssueAttempt|ReturnAttempt;
export type MaintenanceAttempt = ScheduleAttempt|RenewalAttempt;
export type ExtensionAttempt = CustodyAttempt|MaintenanceAttempt;
export type CustodyRow = {companyId:string;assetId:string;id:string;jobId:string;visitId:string|null;issueVersion:number;issuedAt:string;returnCommandId:string|null;returnVersion:number|null;returnCondition:ReturnCondition|null;returnedAt:string|null};
export type ScheduleRow = {companyId:string;assetId:string;serviceType:string;intervalKm:number|null;intervalMonths:number|null;isActive:boolean;version:number;lastCommandId:string|null};
export type RenewalRow = {companyId:string;assetId:string;renewalType:string;dueOn:string;isActive:boolean;version:number;lastCommandId:string|null};
export type MaintenancePlans = {companyId:string;assetId:string;schedules:ScheduleRow[];renewals:RenewalRow[];schedulesTruncated:boolean;renewalsTruncated:boolean;dispatchAuthority:false};
export type CustodyPage = {companyId:string;assetId:string;offset:number;limit:50;hasMore:boolean;rows:CustodyRow[]};
export type JobOption = {id:string;companyId:string;title:string;status:string};
export type VisitOption = {id:string;companyId:string;workOrderId:string;status:string;scheduledStart:string};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const identifier=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);
const key=(v:unknown)=>typeof v==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(v);
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fields=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const condition=(v:unknown)=>typeof v==='string'&&(returnConditions as readonly string[]).includes(v);
const timestamp=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(v)&&Number.isFinite(Date.parse(v));
export function validDay(v:unknown):v is string {return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v>='1900-01-01'&&v<='2200-12-31'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;}
const nullableInt=(v:unknown,max:number)=>v===null||integer(v,1,max);
const scheduleFields=(v:Record<string,unknown>)=>key(v.serviceType)&&nullableInt(v.intervalKm,1000000)&&nullableInt(v.intervalMonths,120)&&(v.intervalKm!==null||v.intervalMonths!==null)&&typeof v.isActive==='boolean';
const renewalFields=(v:Record<string,unknown>)=>key(v.renewalType)&&validDay(v.dueOn)&&typeof v.isActive==='boolean';
export function validExtensionAttempt(group:'custody'|'maintenance',v:unknown):v is ExtensionAttempt {
 if(!obj(v)||!fields(v,['kind','body'])||!obj(v.body))return false;
 const b=v.body;
 if(group==='custody') {
  if(v.kind==='issue')return fields(b,['id','jobId','visitId','expectedVersion'])&&identifier(b.id)&&identifier(b.jobId)&&(b.visitId===null||identifier(b.visitId))&&integer(b.expectedVersion,1,2147483645);
  if(v.kind==='return')return fields(b,['id','commandId','expectedVersion','conditionState'])&&identifier(b.id)&&identifier(b.commandId)&&integer(b.expectedVersion,1,2147483646)&&condition(b.conditionState);
  return false;
 }
 if(!identifier(b.commandId)||!integer(b.expectedVersion,0,2147483646))return false;
 if(v.kind==='schedule')return fields(b,['serviceType','intervalKm','intervalMonths','isActive','expectedVersion','commandId'])&&scheduleFields(b);
 if(v.kind==='renewal')return fields(b,['renewalType','dueOn','isActive','expectedVersion','commandId'])&&renewalFields(b);
 return false;
}
const fail=()=>{throw new Error('The returned record did not match this asset request. Refresh and reconcile before continuing.');};
const scopeMatches=(v:Record<string,unknown>,s:ExtensionScope,assetId:string)=>identifier(s.companyId)&&identifier(assetId)&&v.companyId===s.companyId&&v.assetId===assetId;
function custodyRow(v:unknown,s:ExtensionScope,a:string):v is CustodyRow {
 if(!obj(v)||!scopeMatches(v,s,a)||!identifier(v.id)||!identifier(v.jobId)||!(v.visitId===null||identifier(v.visitId))||!integer(v.issueVersion,1,2147483645)||!timestamp(v.issuedAt))return false;
 if(v.returnedAt===null)return v.returnCommandId===null&&v.returnVersion===null&&v.returnCondition===null;
 return timestamp(v.returnedAt)&&Date.parse(v.returnedAt as string)>=Date.parse(v.issuedAt as string)&&identifier(v.returnCommandId)&&v.returnVersion===(v.issueVersion as number)+1&&condition(v.returnCondition);
}
function planRow(v:unknown,s:ExtensionScope,a:string,k:'schedule'|'renewal'):boolean {
 return obj(v)&&scopeMatches(v,s,a)&&integer(v.version,1,2147483647)&&(v.lastCommandId===null||identifier(v.lastCommandId))&&(k==='schedule'?scheduleFields(v):renewalFields(v));
}
function unique(rows:unknown[],field:string){return new Set(rows.map(v=>(v as Record<string,unknown>)[field])).size===rows.length;}
export function parseCustodyPage(v:unknown,s:ExtensionScope,a:string,offset:number):CustodyPage {
 if(!integer(offset,0,100000)||!obj(v)||!scopeMatches(v,s,a)||v.offset!==offset||v.limit!==50||typeof v.hasMore!=='boolean'||!Array.isArray(v.rows)||v.rows.length>50||(v.hasMore&&v.rows.length!==50)||!v.rows.every(r=>custodyRow(r,s,a))||!unique(v.rows,'id')||v.rows.filter(r=>r.returnedAt===null).length>1)fail();
 return v as CustodyPage;
}
export function parseMaintenancePlans(v:unknown,s:ExtensionScope,a:string):MaintenancePlans {
 if(!obj(v)||!scopeMatches(v,s,a)||v.dispatchAuthority!==false||typeof v.schedulesTruncated!=='boolean'||typeof v.renewalsTruncated!=='boolean'||!Array.isArray(v.schedules)||!Array.isArray(v.renewals)||v.schedules.length>100||v.renewals.length>100||(v.schedulesTruncated&&v.schedules.length!==100)||(v.renewalsTruncated&&v.renewals.length!==100)||!v.schedules.every(r=>planRow(r,s,a,'schedule'))||!v.renewals.every(r=>planRow(r,s,a,'renewal'))||!unique(v.schedules,'serviceType')||!unique(v.renewals,'renewalType'))fail();
 return v as MaintenancePlans;
}
export function confirmsExtension(v:unknown,s:ExtensionScope,a:string,attempt:ExtensionAttempt):boolean {
 if(!obj(v)||!scopeMatches(v,s,a))return false;
 if(attempt.kind==='issue'){const b=attempt.body;return validExtensionAttempt('custody',attempt)&&custodyRow(v,s,a)&&v.id===b.id&&v.jobId===b.jobId&&v.visitId===b.visitId&&v.issueVersion===b.expectedVersion&&v.returnedAt===null;}
 if(attempt.kind==='return'){const b=attempt.body;return validExtensionAttempt('custody',attempt)&&custodyRow(v,s,a)&&v.id===b.id&&v.returnCommandId===b.commandId&&v.returnVersion===b.expectedVersion&&v.returnCondition===b.conditionState&&v.returnedAt!==null;}
 const b=attempt.body;
 if(!validExtensionAttempt('maintenance',attempt)||!planRow(v,s,a,attempt.kind)||v.version!==b.expectedVersion+1||v.lastCommandId!==b.commandId||v.isActive!==b.isActive)return false;
 if(attempt.kind==='schedule')return v.serviceType===attempt.body.serviceType&&v.intervalKm===attempt.body.intervalKm&&v.intervalMonths===attempt.body.intervalMonths;
 return v.renewalType===attempt.body.renewalType&&v.dueOn===attempt.body.dueOn;
}
export function optionalInterval(text:string,max:number):number|null|undefined {
 const t=text.trim();if(t==='')return null;if(!/^\d+$/.test(t))return undefined;const n=Number(t);return integer(n,1,max)?n:undefined;
}
export const issueEligible=(a:{assetType:string;lifecycleState:string;conditionState:string;version:number})=>['equipment','tool'].includes(a.assetType)&&['registered','available'].includes(a.lifecycleState)&&['new','good','fair'].includes(a.conditionState)&&integer(a.version,1,2147483645);
export const returnEligible=(a:{lifecycleState:string;version:number},r:CustodyRow)=>a.lifecycleState==='assigned'&&r.returnedAt===null&&a.version===r.issueVersion+1&&integer(a.version,1,2147483646);
export function parseJobOptions(v:unknown,s:ExtensionScope):{rows:JobOption[];possiblyTruncated:boolean} {
 if(!Array.isArray(v)||v.length>100||!v.every(r=>obj(r)&&r.companyId===s.companyId&&identifier(r.id)&&typeof r.title==='string'&&typeof r.status==='string')||!unique(v,'id'))fail();
 const rows=v as JobOption[];return {rows:rows.filter(r=>['scheduled','in_progress'].includes(r.status)),possiblyTruncated:rows.length===100};
}
export function parseVisitOptions(v:unknown,s:ExtensionScope,jobId:string):{rows:VisitOption[];possiblyTruncated:boolean} {
 if(!identifier(jobId)||!Array.isArray(v)||v.length>100||!v.every(r=>obj(r)&&r.companyId===s.companyId&&identifier(r.id)&&r.workOrderId===jobId&&typeof r.status==='string'&&timestamp(r.scheduledStart))||!unique(v,'id'))fail();
 const rows=v as VisitOption[];return {rows:rows.filter(r=>['scheduled','arrived','in_progress'].includes(r.status)),possiblyTruncated:rows.length===100};
}
