import {z} from 'zod';
import {AuthStorage} from '@/lib/auth-storage';
import {checkedWorkspaceAuthorization,workspaceActorId} from '@/lib/workspace-company-request';
import {apiRequest} from '@/lib/queryClient';
export type Scope={companyId:string;actorId:string};
export function attendanceScope():Scope|null{
 try{
  const header=AuthStorage.getAuthHeader();if(!header||AuthStorage.isSessionTimedOut())return null;
  const part=header.split('.')[1],claims=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/')));
  if(typeof claims.companyId!=='string')return null;
  return {companyId:claims.companyId,actorId:workspaceActorId(header,claims.companyId)};
 }catch{return null;}
}
const timestamp=z.string().datetime({offset:true});
export const sessionSchema=z.object({id:z.string().uuid(),companyId:z.string().uuid(),staffId:z.string().min(1),clockInAt:timestamp,clockOutAt:timestamp.nullable(),voidedAt:timestamp.nullable(),version:z.number().int().positive()});
export type Session=z.infer<typeof sessionSchema>;
const identity=z.object({companyId:z.string().uuid(),actorId:z.string().min(1),staffId:z.string().min(1),canManage:z.boolean()});
export const historySchema=identity.extend({from:timestamp,to:timestamp,current:sessionSchema.nullable(),sessions:z.array(sessionSchema).max(500)});
export type History=z.infer<typeof historySchema>;
const receipt=z.object({session:sessionSchema,replayed:z.boolean()});
const exportSchema=identity.extend({from:timestamp,to:timestamp,observedAt:timestamp,sessions:z.array(sessionSchema.extend({elapsedSeconds:z.number().int().nonnegative()})).max(1000),totalElapsedSeconds:z.number().int().nonnegative(),kind:z.literal('raw_attendance_evidence'),payrollCalculated:z.literal(false)});
const eventSchema=identity.extend({sessionId:z.string().uuid(),events:z.array(z.object({action:z.enum(['clock_in','clock_out','correct','void']),actorId:z.string(),reason:z.string().nullable(),before:sessionSchema.nullable(),after:sessionSchema,recordedAt:timestamp})).max(200)});
export type Evidence=z.infer<typeof exportSchema>;
const prefix='/api/desk/business/attendance';
export function authorize(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
export async function attendanceRequest<T>(s:Scope,method:'GET'|'POST',path:string,schema:z.ZodType<T>,body?:unknown):Promise<T>{
 authorize(s);const response=await apiRequest(method,prefix+path,body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId});const data=schema.parse((await response.json()).data);authorize(s);return data;
}
function checkedIdentity<T extends {companyId:string;actorId:string;staffId:string}>(s:Scope,staff:string,d:T){if(d.companyId!==s.companyId||d.actorId!==s.actorId||d.staffId!==staff)throw Error('Attendance scope changed');return d;}
function checkSession(s:Scope,staff:string,r:Session){if(r.companyId!==s.companyId||r.staffId!==staff)throw Error('Attendance scope changed');return r;}
export const staffPath=(id:string)=>'/staff/'+encodeURIComponent(id);
export async function readHistory(s:Scope,staff:string|null,from:string,to:string){
 const target=staff??s.actorId,query=new URLSearchParams({from,to});
 const d=checkedIdentity(s,target,await attendanceRequest(s,'GET',(staff?staffPath(staff):'/self')+'?'+query,historySchema));
 if(d.from!==from||d.to!==to)throw Error('Attendance period changed');
 if(d.current)checkSession(s,target,d.current);
 d.sessions.forEach(r=>checkSession(s,target,r));return d;
}
export async function sendClock(s:Scope,staff:string|null,path:string,body:unknown){
 const d=await attendanceRequest(s,'POST',(staff?staffPath(staff):'/self')+path,receipt,body);
 checkSession(s,staff??s.actorId,d.session);return d;
}
export async function exportEvidence(s:Scope,staff:string,from:string,to:string){
 const d=checkedIdentity(s,staff,await attendanceRequest(s,'POST',staffPath(staff)+'/export',exportSchema,{from,to,confirmed:true}));
 if(d.from!==from||d.to!==to||d.sessions.reduce((n,r)=>n+r.elapsedSeconds,0)!==d.totalElapsedSeconds)throw Error('Attendance export changed');
 d.sessions.forEach(r=>checkSession(s,staff,r));return d;
}
export async function readEvents(s:Scope,staff:string,id:string){
 const d=checkedIdentity(s,staff,await attendanceRequest(s,'GET',staffPath(staff)+'/events/'+encodeURIComponent(id),eventSchema));
 if(d.sessionId!==id)throw Error('Attendance session changed');
 for(const e of d.events){if(e.after.id!==id||e.before&&e.before.id!==id)throw Error('Attendance event changed');checkSession(s,staff,e.after);if(e.before)checkSession(s,staff,e.before);}
 return d.events;
}


const staffDirectorySchema=z.array(z.object({id:z.string().uuid(),companyId:z.string().uuid(),name:z.string(),role:z.enum(['owner','admin','member'])})).max(100);
export async function readStaffDirectory(s:Scope,search:string){
 authorize(s);
 const q=new URLSearchParams({search});
 const rows=await attendanceRequest(s,'GET','/staff-directory?'+q,staffDirectorySchema);authorize(s);
 if(rows.some(r=>r.companyId!==s.companyId)||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('Staff directory scope changed');
 return rows;
}
