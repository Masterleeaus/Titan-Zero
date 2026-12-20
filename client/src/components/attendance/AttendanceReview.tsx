import {useState,useEffect,useRef} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {readEvents,sendClock,type Session,type Scope} from '@/lib/attendance-client';
import {localDateTime,attendancePeriod} from '@/lib/attendance-period';
export default function AttendanceReview({scope,staff,session,close,refresh}:{scope:Scope;staff:string;session:Session;close:()=>void;refresh:()=>void}){
 const [reason,setReason]=useState(''),[start,setStart]=useState(localDateTime(new Date(session.clockInAt))),[end,setEnd]=useState(session.clockOutAt?localDateTime(new Date(session.clockOutAt)):''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[events,setEvents]=useState<Awaited<ReturnType<typeof readEvents>>>([]);
 const pending=useRef<{action:'correct'|'void';body:Record<string,unknown>}|null>(null),running=useRef(false);
 useEffect(()=>{let alive=true;readEvents(scope,staff,session.id).then(v=>{if(alive)setEvents(v);}).catch(()=>{if(alive)setError('Audit history unavailable');});return()=>{alive=false;};},[scope.companyId,scope.actorId,staff,session.id,session.version]);
 async function submit(action:'correct'|'void',retry=false){
  if(running.current||session.voidedAt||(!retry&&!reason.trim()))return;
  if(retry&&(!pending.current||pending.current.action!==action))return;
  running.current=true;setBusy(true);setError('');
  try{
   if(!retry){
    const body={commandId:crypto.randomUUID(),sessionId:session.id,version:session.version,reason:reason.trim()};
    if(action==='correct'){const range=attendancePeriod(start,end);pending.current={action,body:{...body,clockInAt:range.from,clockOutAt:range.to}};}
    else pending.current={action,body};
   }
   if(!pending.current)throw Error('Missing review command');
   await sendClock(scope,staff,'/'+action,pending.current.body);
   pending.current=null;close();refresh();
  }catch{setError('Result uncertain or rejected. Retry the exact command, or close and reload the canonical record before another correction.');}finally{running.current=false;setBusy(false);}
 }
 return <div className="space-y-2 rounded border p-4"><h3 className="font-medium">Review attendance record</h3><p className="text-xs">Corrections preserve original evidence. Voiding removes the session from export. Times use your browser’s local timezone; confirm the displayed dates before saving.</p>
 {session.clockOutAt&&!session.voidedAt&&<><label>Correct clock in<Input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label><label>Correct clock out<Input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label></>}
 {!session.voidedAt&&<><Textarea aria-label="Correction or void reason" value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000}/><div className="flex gap-2">{session.clockOutAt&&<Button disabled={busy||!!error||!reason.trim()} onClick={()=>void submit('correct')}>Confirm correction</Button>}<Button variant="outline" disabled={busy||!!error||!reason.trim()} onClick={()=>void submit('void')}>Confirm void</Button></div></>}
 {error&&<p role="alert">{error}</p>}{pending.current&&error&&<Button disabled={busy} onClick={()=>{if(pending.current)void submit(pending.current.action,true);}}>Retry exact review command</Button>}<h4 className="font-medium">Recorded changes</h4>{events.map((e,i)=><div key={i} className="text-sm">{e.action} · {new Date(e.recordedAt).toLocaleString()} · {e.actorId}{e.reason?' · '+e.reason:''}</div>)}<Button variant="outline" onClick={close} disabled={busy}>Close review</Button></div>;
}

