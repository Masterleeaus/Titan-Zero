// Only self clock commands are stored; never persist reasons, timesheet records or manager corrections.
type StorageLike=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Scope={companyId:string;actorId:string};
export type ClockAttempt={path:'/clock-in';body:{commandId:string}}|{path:'/clock-out';body:{commandId:string;sessionId:string;version:number}};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function validate(scope:Scope){
 if(!uuid(scope.companyId)||!scope.actorId||scope.actorId.length>255||/\s/.test(scope.actorId))throw Error('Invalid attendance retry scope');
}
export function attendanceRetryKey(scope:Scope){validate(scope);return 'attendance-self-retry:'+scope.companyId;}
function checked(value:unknown):ClockAttempt{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid saved clock command');
 const r=value as ClockAttempt;
 if(Object.keys(r).length!==2||!r.body||typeof r.body!=='object'||!uuid(r.body.commandId))throw Error('Invalid saved clock command');
 if(r.path==='/clock-in'&&Object.keys(r.body).length===1)return {path:r.path,body:{commandId:r.body.commandId}};
 if(r.path==='/clock-out'&&Object.keys(r.body).length===3&&uuid(r.body.sessionId)&&Number.isSafeInteger(r.body.version)&&r.body.version>0)
 return {path:r.path,body:{commandId:r.body.commandId,sessionId:r.body.sessionId,version:r.body.version}};
 throw Error('Invalid saved clock command');
}
export function readClockAttempt(scope:Scope,storage:StorageLike):ClockAttempt|null{
 const raw=storage.getItem(attendanceRetryKey(scope));if(raw===null)return null;
 const r=JSON.parse(raw);
 if(!r||r.version!==1||r.companyId!==scope.companyId||r.actorId!==scope.actorId)throw Error('Another actor has a pending clock command. Reconcile with that actor.');
 return checked(r.attempt);
}
export function saveClockAttempt(scope:Scope,storage:StorageLike,attempt:ClockAttempt){
 const next=checked(attempt),existing=readClockAttempt(scope,storage);
 if(existing&&JSON.stringify(existing)!==JSON.stringify(next))throw Error('Another clock command is pending');
 if(!existing)storage.setItem(attendanceRetryKey(scope),JSON.stringify({version:1,companyId:scope.companyId,actorId:scope.actorId,attempt:next}));
 return next;
}
export function clearClockAttempt(scope:Scope,storage:StorageLike,attempt:ClockAttempt){
 const current=readClockAttempt(scope,storage);
 if(!current||JSON.stringify(current)!==JSON.stringify(checked(attempt)))throw Error('Clock command changed');
 storage.removeItem(attendanceRetryKey(scope));
}
export async function executeClockAttempt<T>(scope:Scope,storage:StorageLike,attempt:ClockAttempt,retry:boolean,send:(a:ClockAttempt)=>Promise<T>){
 const current=readClockAttempt(scope,storage),next=checked(attempt);
 if(retry&&(!current||JSON.stringify(current)!==JSON.stringify(next)))throw Error('Clock retry changed');
 if(!retry&&current)throw Error('A clock command is already pending');
 saveClockAttempt(scope,storage,next);
 const result=await send(next);
 try{clearClockAttempt(scope,storage,next);return {result,warning:null};}
 catch{return {result,warning:'Clock receipt verified, but browser retry record remains. Reconcile before another clock action.'};}
}
