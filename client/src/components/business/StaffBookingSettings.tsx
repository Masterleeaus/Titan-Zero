import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { weekdays, MAX_BREAKS_PER_DAY, normalizedHours, checkedHours, checkedLeaveList, checkedLeaveResult, hoursPayload, leavePayload, settingsPath, type Hours, type HoursRow, type Conflict, type Day, type Break } from "@/lib/staff-booking-settings";
import type { Staff } from "@/lib/business-job-form";

type Draft={timezone:string;availability:Hours;original:HoursRow|null};
type PendingRemoval={kind:"hours";snapshot:HoursRow}|{kind:"leave";id:string};
const utcDate=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
export function StaffBookingSettings({companyId,actorId,staff,timezone,disabled,onChanged}:{companyId:string;actorId:string;staff:Staff;timezone:string;disabled:boolean;onChanged:()=>void}){
  const client=useQueryClient();
  const [draft,setDraft]=useState<Draft|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const setBreaks=(day:Day,breaks:Break[])=>setDraft(d=>d&&{...d,availability:{...d.availability,[day]:{...d.availability[day],breaks}}});
  const [from,setFrom]=useState(()=>utcDate(0)),[to,setTo]=useState(()=>utcDate(31));
  const [start,setStart]=useState(""),[end,setEnd]=useState(""),[reason,setReason]=useState("");
  const [conflicts,setConflicts]=useState<Conflict[]>([]);
  const [pendingRemoval,setPendingRemoval]=useState<PendingRemoval|null>(null);
  const running=useRef(false);
  const hoursKey=["staff-booking-hours",companyId,actorId,staff.id], leaveKey=["staff-booking-leave",companyId,actorId,staff.id];
  async function request(method:string,path:string,body?:unknown){
    const response=await apiRequest(method,path,body,{expectedCompanyId:companyId,expectedActorId:actorId});
    const result=await response.json();
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
    if(!result||!Object.hasOwn(result,"data"))throw new Error("Staff settings response unavailable.");
    return result.data as unknown;
  }
  const hours=useQuery({queryKey:hoursKey,queryFn:async()=>checkedHours(await request("GET",settingsPath(staff.id,"hours")),companyId,staff.id),retry:false,staleTime:0,refetchOnWindowFocus:true});
  const validRange=!!from&&!!to&&Date.parse(to)>Date.parse(from)&&Date.parse(to)-Date.parse(from)<=366*86400000;
  const leave=useQuery({queryKey:[...leaveKey,from,to],enabled:validRange,queryFn:async()=>checkedLeaveList(await request("GET",settingsPath(staff.id,"time-off")+"?from="+encodeURIComponent(from+"T00:00:00Z")+"&to="+encodeURIComponent(to+"T00:00:00Z")),companyId,staff.id),retry:false,staleTime:0});
  const blocked=disabled||busy;
  const unchanged=hours.isSuccess&&!hours.isFetching&&draft!==null&&JSON.stringify(hours.data)===JSON.stringify(draft.original);
  async function mutate(work:()=>Promise<void>){
    if(blocked||running.current)return;
    running.current=true;setBusy(true);setError("");setNotice("");setPendingRemoval(null);onChanged();
    try{await work();}catch(e){setError(e instanceof Error?e.message:"Request failed. Reload current settings before trying again.");}
    finally{
      setDraft(null);
      try{await Promise.all([client.invalidateQueries({queryKey:hoursKey}),client.invalidateQueries({queryKey:leaveKey})]);onChanged();}
      finally{running.current=false;setBusy(false);}
    }
  }
  const save=(event:FormEvent)=>{
    event.preventDefault();
    if(!draft||!unchanged)return;
    void mutate(async()=>{
      const body=hoursPayload(draft.timezone,draft.availability,draft.original?.version??null,draft.original?.generation??null);
      const row=checkedHours(await request("PUT",settingsPath(staff.id,"hours"),body),companyId,staff.id);
      if(!row||row.version!==(body.expectedVersion??0)+1||(body.expectedGeneration!==null&&row.generation!==body.expectedGeneration))throw new Error("Save could not be confirmed; reload.");
      setNotice("Staff working hours saved.");
    });
  };
  const add=(event:FormEvent)=>{
    event.preventDefault();
    void mutate(async()=>{
      const result=checkedLeaveResult(await request("POST",settingsPath(staff.id,"time-off"),leavePayload(start,end,reason)),companyId,staff.id);
      setConflicts(result.overlappingBookings);setNotice(result.created?"Leave recorded.":"Identical leave already recorded.");
      setStart("");setEnd("");setReason("");
    });
  };
  const confirmRemoval=()=>{
    if(blocked||!pendingRemoval)return;
    if(pendingRemoval.kind==="hours"){
      const row=pendingRemoval.snapshot;
      if(!hours.isSuccess||hours.isFetching||JSON.stringify(hours.data)!==JSON.stringify(row)){
        setPendingRemoval(null);setError("Working hours changed. Reload before removing them.");return;
      }
      void mutate(async()=>{await request("DELETE",settingsPath(staff.id,"hours"),{expectedVersion:row.version,expectedGeneration:row.generation});setNotice("Hours cleared. Verify the refreshed settings.");});
    }else{
      const id=pendingRemoval.id;
      if(!validRange||!leave.isSuccess||leave.isFetching||!leave.data.some(row=>row.id===id)){
        setPendingRemoval(null);setError("Leave list changed. Reload before removing leave.");return;
      }
      void mutate(async()=>{await request("DELETE",settingsPath(staff.id,"time-off",id));setNotice("Leave removal requested. Verify the refreshed list.");});
    }
  };
  return <Card className="space-y-4 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Staff availability settings — {staff.name||staff.id}</h2>
    <p className="text-sm text-muted-foreground">Custom working hours narrow calendar hours. Leave blocks new bookings; existing bookings are not automatically moved.</p>
    {error&&<p role="alert" className="text-destructive">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {hours.isError&&<p role="alert">Working hours unavailable.</p>}{leave.isError&&<p role="alert">Leave unavailable.</p>}
    <Button variant="outline" disabled={blocked} onClick={()=>{setDraft(null);setPendingRemoval(null);void hours.refetch();if(validRange)void leave.refetch();}}>Reload staff settings</Button>
    {hours.isSuccess&&<p>{hours.data?"Custom hours: "+hours.data.timezone+" · version "+hours.data.version:"Follows calendar hours."}</p>}
    {hours.isSuccess&&!draft&&<div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={blocked||hours.isFetching} onClick={()=>setDraft({timezone:hours.data?.timezone??timezone,availability:normalizedHours(hours.data?.availability??{}),original:hours.data})}>Edit weekly hours</Button>
      {hours.data&&<Button variant="outline" disabled={blocked||hours.isFetching} onClick={()=>{const row=hours.data;if(row)setPendingRemoval({kind:"hours",snapshot:row});}}>Use calendar hours</Button>}
    </div>}
    {draft&&<form className="space-y-3" onSubmit={save}>
      <Label className="grid gap-2">IANA timezone<Input value={draft.timezone} maxLength={64} disabled={blocked} onChange={e=>setDraft({...draft,timezone:e.target.value})}/></Label>
      {weekdays.map(day=><div key={day} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Label className="flex items-center gap-2 capitalize"><input type="checkbox" checked={draft.availability[day].enabled} disabled={blocked} onChange={e=>setDraft({...draft,availability:{...draft.availability,[day]:{...draft.availability[day],enabled:e.target.checked}}})}/>{day}</Label>
        <Input aria-label={day+" start"} type="time" value={draft.availability[day].start} disabled={blocked||!draft.availability[day].enabled} onChange={e=>setDraft({...draft,availability:{...draft.availability,[day]:{...draft.availability[day],start:e.target.value}}})}/>
        <Input aria-label={day+" end"} type="time" value={draft.availability[day].end} disabled={blocked||!draft.availability[day].enabled} onChange={e=>setDraft({...draft,availability:{...draft.availability,[day]:{...draft.availability[day],end:e.target.value}}})}/>
        {(draft.availability[day].breaks??[]).map((b,i)=><div key={i} className="flex flex-wrap items-center gap-2 sm:col-span-3 sm:pl-6">
          <span className="text-sm">Break</span>
          <Input aria-label={day+" break "+(i+1)+" start"} type="time" className="w-32" value={b.start} disabled={blocked||!draft.availability[day].enabled} onChange={e=>setBreaks(day,(draft.availability[day].breaks??[]).map((x,j)=>j===i?{...x,start:e.target.value}:x))}/>
          <Input aria-label={day+" break "+(i+1)+" end"} type="time" className="w-32" value={b.end} disabled={blocked||!draft.availability[day].enabled} onChange={e=>setBreaks(day,(draft.availability[day].breaks??[]).map((x,j)=>j===i?{...x,end:e.target.value}:x))}/>
          <Button type="button" variant="outline" disabled={blocked} onClick={()=>setBreaks(day,(draft.availability[day].breaks??[]).filter((_,j)=>j!==i))}>Remove break</Button>
        </div>)}
        {draft.availability[day].enabled&&(draft.availability[day].breaks??[]).length<MAX_BREAKS_PER_DAY&&<div className="sm:col-span-3 sm:pl-6"><Button type="button" variant="outline" disabled={blocked} onClick={()=>setBreaks(day,[...(draft.availability[day].breaks??[]),{start:"12:00",end:"12:30"}])}>Add break</Button></div>}
      </div>)}
      {!unchanged&&<p role="status">Settings are refreshing or changed. Reload before saving.</p>}
      <div className="flex gap-2"><Button type="submit" disabled={blocked||!unchanged}>Save weekly hours</Button><Button type="button" variant="outline" disabled={blocked} onClick={()=>setDraft(null)}>Cancel</Button></div>
    </form>}
    <h3 className="font-semibold">Time off</h3>
    <div className="grid gap-2 sm:grid-cols-2"><Label>From date (UTC)<Input type="date" value={from} disabled={blocked} onChange={e=>setFrom(e.target.value)}/></Label><Label>End date (exclusive, UTC)<Input type="date" value={to} disabled={blocked} onChange={e=>setTo(e.target.value)}/></Label></div>
    {!validRange&&<p role="alert">Choose an increasing range of up to 366 days.</p>}
    {leave.isSuccess&&validRange&&leave.data.map(row=><div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2"><span>{row.startsAt} – {row.endsAt}{row.reason?" · "+row.reason:""}</span><Button variant="outline" disabled={blocked||leave.isFetching} onClick={()=>setPendingRemoval({kind:"leave",id:row.id})}>Remove</Button></div>)}
    <form className="space-y-2" onSubmit={add}>
      <div className="grid gap-2 sm:grid-cols-2"><Label>Leave starts (UTC)<Input type="datetime-local" required value={start} disabled={blocked} onChange={e=>setStart(e.target.value)}/></Label><Label>Leave ends (UTC)<Input type="datetime-local" required value={end} disabled={blocked} onChange={e=>setEnd(e.target.value)}/></Label></div>
      <Label>Reason (optional)<Input value={reason} maxLength={500} disabled={blocked} onChange={e=>setReason(e.target.value)}/></Label><Button type="submit" disabled={blocked||!start||!end}>Record leave</Button>
    </form>
    {pendingRemoval&&<div role="group" aria-label="Confirm removal" className="space-y-2 rounded border p-3"><p>{pendingRemoval.kind==="hours"?"Remove custom hours and return to the calendar’s hours?":"Remove the selected leave block? The time may become bookable."}</p><div className="flex gap-2"><Button variant="destructive" disabled={blocked} onClick={confirmRemoval}>Confirm removal</Button><Button variant="outline" disabled={blocked} onClick={()=>setPendingRemoval(null)}>Cancel</Button></div></div>}
    {conflicts.length>0&&<div role="status" className="space-y-1 rounded border p-3"><p className="font-medium">Existing bookings need manual review ({conflicts.length})</p>{conflicts.map(row=><p key={row.id} className="break-all text-sm">{row.id} · {row.startsAt} – {row.endsAt}</p>)}</div>}
  </Card>;
}
