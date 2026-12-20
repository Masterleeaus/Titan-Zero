import {useEffect,useState,useRef} from 'react';
import {Card} from '@/components/ui/card';
import {attendanceScope,authorize,readHistory,sendClock,type Scope,type History,type Session} from '@/lib/attendance-client';
import {initialAttendancePeriod,attendancePeriod} from '@/lib/attendance-period';
import AttendanceClock from '@/components/attendance/AttendanceClock';
import AttendanceHistory from '@/components/attendance/AttendanceHistory';
import AttendancePeriod from '@/components/attendance/AttendancePeriod';
import AttendanceReview from '@/components/attendance/AttendanceReview';
import AttendanceExport from '@/components/attendance/AttendanceExport';
import AttendanceStaffPicker from '@/components/attendance/AttendanceStaffPicker';
import {attendanceRetryKey,readClockAttempt,clearClockAttempt,executeClockAttempt,type ClockAttempt} from '@/lib/attendance-retry';
function Workspace({scope}:{scope:Scope}){
 const initial=initialAttendancePeriod(),[from,setFrom]=useState(initial.from),[to,setTo]=useState(initial.to),[staff,setStaff]=useState<string|null>(null);
 const [self,setSelf]=useState<History|null>(null),[history,setHistory]=useState<History|null>(null),[selection,setSelection]=useState<Session|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[lost,setLost]=useState(false);
 const [pending,setPending]=useState<ClockAttempt|null>(null),[journalError,setJournalError]=useState('');
 const [dismissCommandId,setDismissCommandId]=useState<string|null>(null);
 const running=useRef(false),alive=useRef(true);
 function syncJournal(){try{authorize(scope);if(!navigator.locks)throw Error('Secure browser coordination is required for clock changes.');setPending(readClockAttempt(scope,localStorage));setJournalError('');}catch(e){setJournalError(e instanceof Error?e.message:'Clock retry storage unavailable');setPending(null);}}
 async function reload(selected=staff){if(running.current)return;setDismissCommandId(null);running.current=true;setBusy(true);setError('');setSelection(null);setHistory(null);setSelf(null);
  try{const period=attendancePeriod(from,to),mine=await readHistory(scope,null,period.from,period.to);
   if(!alive.current)return;setSelf(mine);
   if(selected&&mine.canManage){const data=await readHistory(scope,selected,period.from,period.to);if(alive.current)setHistory(data);}
   else if(alive.current)setHistory(mine);
  }catch{if(alive.current)setError('Attendance unavailable. Check the period and permissions.');}finally{running.current=false;if(alive.current)setBusy(false);}
 }
 useEffect(()=>{alive.current=true;syncJournal();void reload(null);const check=()=>{try{authorize(scope);syncJournal();}catch{setLost(true);setSelf(null);setHistory(null);setSelection(null);}};window.addEventListener('focus',check);window.addEventListener('storage',check);return()=>{alive.current=false;window.removeEventListener('focus',check);window.removeEventListener('storage',check);};},[scope.companyId,scope.actorId]);
 async function clock(retry=false){
  if(!self||running.current||lost||journalError)return;
  const current=self.current;
  const attempt:ClockAttempt|null=retry?pending:current?{path:'/clock-out',body:{commandId:crypto.randomUUID(),sessionId:current.id,version:current.version}}:{path:'/clock-in',body:{commandId:crypto.randomUUID()}};
  if(!attempt)return;
  setDismissCommandId(null);
  running.current=true;setBusy(true);setError('');
  let warning:string|null=null;
  try{authorize(scope);const outcome=await navigator.locks.request(attendanceRetryKey(scope),{mode:'exclusive',ifAvailable:true},async lock=>{
   if(!lock)throw Error('Another tab is reconciling attendance');
   authorize(scope);
   return executeClockAttempt(scope,localStorage,attempt,retry,a=>sendClock(scope,null,a.path,a.body));
  });warning=outcome.warning;}
  catch{warning='Clock result uncertain or rejected. Refresh and retry the same saved command, or reconcile before dismissing.';}
  finally{running.current=false;if(alive.current){syncJournal();setBusy(false);}}
  if(alive.current){await reload();if(warning)setError(warning);}
 }
 async function dismiss(){
  if(!pending||!self||running.current||journalError||dismissCommandId!==pending.body.commandId)return;
  setDismissCommandId(null);
  running.current=true;setBusy(true);
  try{await navigator.locks.request(attendanceRetryKey(scope),{mode:'exclusive',ifAvailable:true},async lock=>{
   if(!lock)throw Error('Another tab is reconciling attendance');authorize(scope);clearClockAttempt(scope,localStorage,pending);
  });}catch{setError('Clock retry could not be dismissed.');}
  finally{running.current=false;if(alive.current){syncJournal();setBusy(false);}}
  if(alive.current)await reload();
 }
 if(lost)return <p role="alert">Company or user changed. Reload attendance.</p>;
 try{authorize(scope);}catch{return <p role="alert">Company or user changed. Reload attendance.</p>;}
 return <div className="space-y-4 p-4"><h1 className="text-xl font-semibold">Staff attendance</h1><p className="text-sm text-muted-foreground">Record working time separately from cleaning visits and payroll.</p>
 {self&&<AttendanceClock current={self.current} busy={busy||!!pending||!!journalError} action={()=>void clock()}/>}
 {journalError&&<p role="alert">{journalError}</p>}
 {pending&&<Card className="p-3 space-y-2"><p>A self-clock command is saved in this browser. Refresh and reconcile recorded attendance before repeating. The exact retry uses the original command identity.</p><div className="flex gap-2"><button disabled={busy||!self} onClick={()=>void clock(true)}>Retry saved command</button><button disabled={busy||!self} onClick={()=>setDismissCommandId(pending.body.commandId)}>Dismiss after review</button></div>{dismissCommandId===pending.body.commandId&&<div role="group" aria-label="Confirm dismissing the saved command"><p>Only dismiss after checking your current attendance and confirming this command must not be retried.</p><button type="button" onClick={()=>setDismissCommandId(null)}>Keep saved command</button><button type="button" disabled={busy||!self||!!journalError} onClick={()=>void dismiss()}>Confirm dismissal</button></div>}</Card>}
 <Card className="space-y-3 p-4"><AttendancePeriod from={from} to={to} setFrom={setFrom} setTo={setTo} refresh={()=>void reload()} busy={busy}/>
 {self?.canManage&&<AttendanceStaffPicker scope={scope} busy={busy} onSelect={next=>{setStaff(next);void reload(next);}}/>}
 {busy&&<p role="status">Loading attendance…</p>}{error&&<p role="alert">{error}</p>}{history&&<><AttendanceHistory sessions={history.sessions} select={staff&&history.canManage?setSelection:undefined}/>{staff&&history.staffId===staff&&history.canManage&&<AttendanceExport key={staff+history.from+history.to} scope={scope} staff={staff} from={history.from} to={history.to}/>}</>}{staff&&selection&&<AttendanceReview key={selection.id+':'+selection.version} scope={scope} staff={staff} session={selection} close={()=>setSelection(null)} refresh={()=>void reload()}/>}</Card></div>;
}
export default function AttendancePage(){const scope=attendanceScope();if(!scope)return <p role="alert">Select an authenticated company to view attendance.</p>;return <Workspace key={scope.companyId+':'+scope.actorId} scope={scope}/>;}

