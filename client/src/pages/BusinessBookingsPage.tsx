import { useEffect, useRef, useState, type FormEvent } from "react";
import { AuthStorage } from "@/lib/auth-storage";
import { workspaceActorId, checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { StaffBookingSettings } from "@/components/business/StaffBookingSettings";
import { CalendarBookingSettings } from "@/components/business/CalendarBookingSettings";
import { InitialCalendarSetup } from "@/components/business/InitialCalendarSetup";
import { suggestedBookingChoices, isSetupBookingEntry } from "@/lib/business-setup-review";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { scopedRows, canRemoveCustomer } from "@/lib/customer-directory";
import { servicesPath, type Service } from "@/lib/business-service-form";
import { staffSearchPath, eligibleStaff, type Staff } from "@/lib/business-job-form";
import { quoteMoney } from "@/lib/business-quote-form";
import { bookingQuotesHref } from "@/lib/business-record-links";
import { bookingBase, bookingRows, calendarRows, range, listPath, availabilityPath, checkedAvailability, createOperation, moveOperation, cancelOperation, slotLabel, canDiscardBookingRetry, verifyBookingReceipt, type Calendar, type Booking, type Availability, type Selection, type Operation } from "@/lib/business-booking-form";

type Companies = {activeCompanyId: string|null; companies: Array<{id:string;role:string|null}>};
const selectClass = "h-11 rounded border bg-background px-3";
const day = (offset: number) => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
function ErrorNotice({error}:{error:unknown}) { return error ? <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{error instanceof Error?error.message:"Request failed."}</p> : null; }
function currentBookingScope(companyId:string,actorId:string):boolean {
  try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);return true;}catch{return false;}
}
async function read<T>(path:string,companyId?:string,actorId?:string):Promise<T> {
  if(companyId&&!actorId)throw new Error("Booking session unavailable.");
  const data=await (await apiRequest("GET",path,undefined,companyId?{expectedCompanyId:companyId,expectedActorId:actorId}:undefined)).json() as T;
  if(companyId&&actorId)checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
  return data;
}
function Workspace({companyId,actorId}:{companyId:string;actorId:string}) {
  const client=useQueryClient();
  const [scopeLost,setScopeLost]=useState(false);
  const scopeValid=!scopeLost&&currentBookingScope(companyId,actorId);
  useEffect(()=>{
    const check=()=>{if(!currentBookingScope(companyId,actorId))setScopeLost(true);};
    check();
    window.addEventListener("storage",check);
    window.addEventListener("focus",check);
    return ()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[companyId,actorId]);
  const [calendarId,setCalendarId]=useState(0),[serviceId,setServiceId]=useState(""),[staffId,setStaffId]=useState("");
  const [from,setFrom]=useState(()=>day(0)),[to,setTo]=useState(()=>day(7)),[offset,setOffset]=useState(0);
  const [staffSearch,setStaffSearch]=useState(""),[staffOffset,setStaffOffset]=useState(0);
  const [fromSetup]=useState(()=>isSetupBookingEntry(window.location.search));
  const setupChoicesUsed=useRef(false);
  const [suggestionsApplied,setSuggestionsApplied]=useState(false);
  const [name,setName]=useState(""),[email,setEmail]=useState(""),[phone,setPhone]=useState("");
  const [move,setMove]=useState<Booking|null>(null),[cancel,setCancel]=useState<Booking|null>(null),[reason,setReason]=useState("");
  const [selection,setSelection]=useState<Selection|null>(null),[start,setStart]=useState("");
  const [error,setError]=useState<unknown>(null),[notice,setNotice]=useState("");
  const [pending,setPending]=useState<Operation|null>(null);
  const pendingRef=useRef<Operation|null>(null);
  const sending=useRef(false);
  const reconciling=useRef(false);
  const [reconcileBusy,setReconcileBusy]=useState(false),[reviewed,setReviewed]=useState<Operation|null>(null);
  const calendars=useQuery({queryKey:["booking-calendars",companyId,actorId],enabled:scopeValid,queryFn:async()=>calendarRows((await read<{data:Calendar[]}>(bookingBase+"/calendars",companyId,actorId)).data),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const services=useQuery({queryKey:["booking-services",companyId,actorId],enabled:scopeValid,queryFn:async()=>scopedRows((await read<{data:Service[]}>(servicesPath+"?includeInactive=false",companyId,actorId)).data,companyId).filter(s=>s.active),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const staff=useQuery({queryKey:["booking-staff",companyId,actorId,staffSearch,staffOffset],enabled:scopeValid,queryFn:async()=>eligibleStaff((await read<{data:Staff[]}>(staffSearchPath(staffSearch,staffOffset),companyId,actorId)).data,companyId),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const calendar=calendars.isSuccess?calendars.data.find(c=>c.id===calendarId):undefined;
  const service=services.isSuccess?services.data.find(s=>s.id===serviceId):undefined;
  const selectedStaff=staff.isSuccess?staff.data.find(s=>s.id===staffId):undefined;
  let listUrl:string|null=null;
  try { if(calendar)listUrl=listPath(calendar.id,from,to,offset); } catch { /* invalid range: no request */ }
  const list=useQuery({queryKey:["booking-list",companyId,actorId,listUrl],enabled:scopeValid&&!!listUrl,queryFn:async()=>bookingRows((await read<{data:Booking[]}>(listUrl!,companyId,actorId)).data,calendarId),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const availability=useQuery({queryKey:["booking-availability",companyId,actorId,selection],enabled:scopeValid&&!!selection&&!!calendar,queryFn:async()=>checkedAvailability(await read<Availability>(availabilityPath(selection!),companyId,actorId),selection!,calendar!.timezone),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const clearSlots=()=>{setSelection(null);setStart("");};
  const refresh=async()=>{clearSlots();await Promise.all([client.invalidateQueries({queryKey:["booking-list",companyId]}),client.invalidateQueries({queryKey:["business-quotes",companyId]}),client.invalidateQueries({queryKey:["business-jobs",companyId]}),client.invalidateQueries({queryKey:["business-visits",companyId]})]);};
  const mutation=useMutation({mutationFn:async(op:Operation)=>{
    const response=await apiRequest(op.method,op.path,op.body,{expectedCompanyId:companyId,expectedActorId:actorId,idempotencyKey:op.key});
    const row=await response.json() as Booking;
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
    return verifyBookingReceipt(row,op,calendarId);
  },onSuccess:async(row)=>{pendingRef.current=null;setPending(null);setReviewed(null);setMove(null);setCancel(null);setReason("");setNotice("Booking "+row.id+" — "+row.status+".");setName("");setEmail("");setPhone("");await refresh();},onError:async()=>{clearSlots();await client.invalidateQueries({queryKey:["booking-list",companyId]});},onSettled:()=>{sending.current=false;},retry:false});
  const locked=!scopeValid||!!pending||mutation.isPending;
  useEffect(()=>{
    if(!fromSetup||setupChoicesUsed.current||locked)return;
    if(calendarId||serviceId||staffId||staffSearch||staffOffset||move||cancel){setupChoicesUsed.current=true;return;}
    if(!calendars.isSuccess||!services.isSuccess||!staff.isSuccess||calendars.isFetching||services.isFetching||staff.isFetching||!calendars.isFetchedAfterMount||!services.isFetchedAfterMount||!staff.isFetchedAfterMount)return;
    if(!currentBookingScope(companyId,actorId))return;
    setupChoicesUsed.current=true;
    try{
      const choices=suggestedBookingChoices(calendars.data,services.data,staff.data,companyId,actorId);
      if(choices.calendarId)setCalendarId(choices.calendarId);
      if(choices.serviceId)setServiceId(choices.serviceId);
      if(choices.staffId)setStaffId(choices.staffId);
      if(choices.calendarId||choices.serviceId||choices.staffId)setSuggestionsApplied(true);
    }catch(e){setError(e);}
  },[fromSetup,locked,calendarId,serviceId,staffId,staffSearch,staffOffset,move,cancel,calendars.isSuccess,calendars.isFetching,calendars.isFetchedAfterMount,calendars.data,services.isSuccess,services.isFetching,services.isFetchedAfterMount,services.data,staff.isSuccess,staff.isFetching,staff.isFetchedAfterMount,staff.data,companyId,actorId]);
  const execute=(op:Operation)=>{
    if(!scopeValid||!currentBookingScope(companyId,actorId)||sending.current||reconciling.current)return;
    if(pendingRef.current&&pendingRef.current!==op)return;
    pendingRef.current=op;setPending(op);setReviewed(null);sending.current=true;setError(null);setNotice("");mutation.mutate(op);
  };
  const refreshForReconciliation=async(op:Operation)=>{
    if(!listUrl||sending.current||reconciling.current||pendingRef.current!==op)return;
    reconciling.current=true;setReconcileBusy(true);setReviewed(null);setError(null);
    try {
      const result=await list.refetch();
      if(result.isSuccess&&pendingRef.current===op&&!sending.current)setReviewed(op);
    }catch(e){setError(e);}finally{reconciling.current=false;setReconcileBusy(false);}
  };
  const discardReviewedRetry=(op:Operation)=>{
    if(!canDiscardBookingRetry(pendingRef.current,reviewed,sending.current||reconciling.current,list.isSuccess&&!list.isFetching)||pendingRef.current!==op)return;
    pendingRef.current=null;setPending(null);setReviewed(null);mutation.reset();setMove(null);setCancel(null);
  };
  const attempt=(make:()=>Operation)=>{if(locked||pendingRef.current)return;try{execute(make());}catch(e){setError(e);}};
  const search=(event:FormEvent)=>{
    event.preventDefault();setError(null);setNotice("");
    try {
      if(locked||!calendar||!service||!selectedStaff||calendars.isFetching||services.isFetching||staff.isFetching)throw new Error("Choose a current calendar, service and staff member.");
      const next={calendarId:calendar.id,serviceId:service.id,staffUserId:selectedStaff.id,...range(from,to),durationMinutes:move?(Date.parse(move.endsAt)-Date.parse(move.startsAt))/60000:service.durationMinutes};
      availabilityPath(next);setStart("");setSelection(next);
      if(selection&&availabilityPath(selection)===availabilityPath(next))void availability.refetch();
    }catch(e){clearSlots();setError(e);}
  };
  const chooseMove=(row:Booking)=>{setMove(row);setCancel(null);setServiceId(row.serviceId??"");setStaffId(row.staffUserId??"");setStaffSearch("");setStaffOffset(0);clearSlots();setNotice("");};
  const ready=!!selection&&!!calendar&&!!service&&!!selectedStaff&&availability.isSuccess&&!availability.isFetching&&!calendars.isFetching&&!services.isFetching&&!staff.isFetching&&selection.serviceId===service.id&&selection.staffUserId===selectedStaff.id;
  const availableSlots=ready?(availability.data?.slots??[]):[];
  const submitSlot=(event:FormEvent)=>{
    event.preventDefault();
    if(!ready||!selection||!calendar||!availability.data)return;
    attempt(()=>move?moveOperation(move,availability.data!,selection,calendar.timezone,start,crypto.randomUUID()):createOperation(availability.data!,selection,calendar.timezone,start,{name,email,phone},crypto.randomUUID()));
  };
  const showTime=(value:string)=>slotLabel(value,calendar?.timezone??"UTC");
  if(!scopeValid)return <p role="alert">Your company or user session changed. Reload the bookings workspace.</p>;
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-semibold">Bookings</h1><p className="text-muted-foreground">Find availability, confirm a booking, move it or cancel it. Prices and booking conflicts are checked by the server.</p></header>
    {suggestionsApplied&&<p role="status" className="rounded border p-3 text-sm">Available setup choices were preselected from your saved records. Review or change them, then find available slots. Nothing has been booked.</p>}
    <ErrorNotice error={error}/><ErrorNotice error={mutation.error}/>{notice&&<p role="status">{notice}</p>}
    {pending&&<Card className="space-y-3 p-4">
      <p role="status">{mutation.isPending?"Submitting booking…":"The request outcome is uncertain or was rejected. Retry the identical request, or reconcile the booking list before starting a new operation."}</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={mutation.isPending||reconcileBusy} onClick={()=>execute(pending)}>Retry same request</Button>
        <Button variant="outline" disabled={mutation.isPending||reconcileBusy||list.isFetching||!listUrl} onClick={()=>void refreshForReconciliation(pending)}>Refresh bookings for reconciliation</Button>
        {canDiscardBookingRetry(pending,reviewed,mutation.isPending||reconcileBusy,list.isSuccess&&!list.isFetching)&&<AlertDialog>
          <AlertDialogTrigger asChild><Button variant="outline">Discard retry after review</Button></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader><AlertDialogTitle>Discard the saved retry?</AlertDialogTitle><AlertDialogDescription>Confirm that you checked the refreshed booking list and will not duplicate an existing booking. Discarding the retry does not cancel a booking or undo a server request. If you are uncertain, keep the retry.</AlertDialogDescription></AlertDialogHeader>
            <AlertDialogFooter><AlertDialogCancel>Keep retry</AlertDialogCancel><AlertDialogAction onClick={()=>discardReviewedRetry(pending)}>I have checked the list — discard retry</AlertDialogAction></AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </div>
      {reviewed===pending&&<p role="status" className="text-sm">Bookings refreshed. Review the current list before discarding. If this list is insufficient to establish the outcome, keep and retry the same request.</p>}
      <p className="text-xs text-muted-foreground">Keep this tab open until resolved. Refreshing or leaving the workspace loses the in-memory retry key.</p>
    </Card>}
    <Card className="space-y-4 p-4 md:p-6">
      <h2 className="text-lg font-semibold">Calendar and date range</h2>
      <ErrorNotice error={calendars.error}/><ErrorNotice error={services.error}/><ErrorNotice error={staff.error}/>
      {calendars.isError&&<Button variant="outline" disabled={locked} onClick={()=>void calendars.refetch()}>Reload calendars</Button>}
      <Label className="grid gap-2">Calendar<select className={selectClass} value={calendarId||""} disabled={locked||calendars.isFetching} onChange={e=>{setupChoicesUsed.current=true;setCalendarId(Number(e.target.value));setOffset(0);setMove(null);setCancel(null);clearSlots();}}><option value="">Select calendar</option>{(calendars.isSuccess?calendars.data:[]).map(c=><option key={c.id} value={c.id}>{c.name} · {c.timezone}</option>)}</select></Label>
      {calendars.isSuccess&&!calendars.isFetching&&!calendars.data.length&&!locked&&<InitialCalendarSetup companyId={companyId} actorId={actorId} onReady={id=>{if(id!==null)setCalendarId(id);clearSlots();void client.invalidateQueries({queryKey:["booking-calendars",companyId]});}}/>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Label className="grid gap-2">From date (UTC)<Input type="date" value={from} disabled={locked} onChange={e=>{setFrom(e.target.value);setOffset(0);clearSlots();}}/></Label>
        <Label className="grid gap-2">End date, exclusive (UTC)<Input type="date" value={to} disabled={locked} onChange={e=>{setTo(e.target.value);setOffset(0);clearSlots();}}/></Label>
      </div>
      <p className="text-sm text-muted-foreground">Search ranges use midnight UTC; times below display in {calendar?.timezone??"the selected calendar timezone"}. Maximum 31 days.</p>
    </Card>
    {calendar&&!calendars.isFetching&&<CalendarBookingSettings key={companyId+":"+actorId+":calendar:"+calendar.id} companyId={companyId} actorId={actorId} calendarNumber={calendar.id} disabled={locked} onChanged={()=>{clearSlots();void client.invalidateQueries({queryKey:["booking-availability",companyId]});void client.invalidateQueries({queryKey:["booking-calendars",companyId]});}}/>}
    {selectedStaff&&calendar&&!staff.isFetching&&<StaffBookingSettings key={companyId+":"+actorId+":"+selectedStaff.id} companyId={companyId} actorId={actorId} staff={selectedStaff} timezone={calendar.timezone} disabled={locked} onChanged={()=>{clearSlots();void client.invalidateQueries({queryKey:["booking-availability",companyId]});void client.invalidateQueries({queryKey:["booking-list",companyId]});}}/>}
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="space-y-4 p-4 md:p-6">
        <h2 className="text-lg font-semibold">{move?"Move booking "+move.id:"Find and confirm a booking"}</h2>
        {move&&<Button variant="outline" disabled={locked} onClick={()=>{setMove(null);clearSlots();}}>Back to new booking</Button>}
        <form className="space-y-3" onSubmit={search}>
          <Label className="grid gap-2">Service<select className={selectClass} disabled={locked||!!move||services.isFetching} value={serviceId} onChange={e=>{setupChoicesUsed.current=true;setServiceId(e.target.value);clearSlots();}}><option value="">Select active service</option>{(services.isSuccess?services.data:[]).map(s=><option key={s.id} value={s.id}>{s.name} · {s.durationMinutes} min</option>)}</select></Label>
          {services.isSuccess&&services.data.length===100&&<p className="text-xs text-muted-foreground">First 100 services only.</p>}
          {move&&!service&&<p role="alert">Original service is unavailable in the current catalogue. This booking needs staff review.</p>}
          <Label className="grid gap-2">Find staff<Input value={staffSearch} maxLength={100} disabled={locked} onChange={e=>{setupChoicesUsed.current=true;setStaffSearch(e.target.value);setStaffOffset(0);if(!move)setStaffId("");clearSlots();}}/></Label>
          <Label className="grid gap-2">Staff<select className={selectClass} disabled={locked||!!move||staff.isFetching} value={selectedStaff?.id??""} onChange={e=>{setupChoicesUsed.current=true;setStaffId(e.target.value);clearSlots();}}><option value="">Select active staff</option>{(staff.isSuccess?staff.data:[]).map(s=><option key={s.id} value={s.id}>{s.name||s.id.slice(0,8)}</option>)}</select></Label>
          {move&&!selectedStaff&&<p className="text-sm">Find the originally assigned staff member in the current active directory.</p>}
          <div className="flex gap-2">{staffOffset>0&&<Button type="button" variant="outline" disabled={locked} onClick={()=>{setupChoicesUsed.current=true;setStaffOffset(staffOffset-100);if(!move)setStaffId("");clearSlots();}}>Previous staff</Button>}{staff.isSuccess&&staff.data.length===100&&staffOffset<100000&&<Button type="button" variant="outline" disabled={locked} onClick={()=>{setupChoicesUsed.current=true;setStaffOffset(staffOffset+100);if(!move)setStaffId("");clearSlots();}}>More staff</Button>}</div>
          <Button type="submit" disabled={locked||!calendar||!service||!selectedStaff||availability.isFetching||calendars.isFetching||services.isFetching||staff.isFetching}>Find available slots</Button>
        </form>
        {availability.isFetching&&<p role="status">Checking real availability…</p>}<ErrorNotice error={availability.error}/>
        {ready&&availableSlots.length===0&&<p>No available slots in this range.</p>}
        {ready&&availableSlots.length>0&&<form className="space-y-3" onSubmit={submitSlot}>
          <Label className="grid gap-2">Available slot<select className={selectClass} required value={start} disabled={locked} onChange={e=>setStart(e.target.value)}><option value="">Select a slot</option>{availableSlots.map(s=><option key={s.start} value={s.start}>{showTime(s.start)} – {showTime(s.end)}</option>)}</select></Label>
          {!move&&<><Label className="grid gap-2">Customer name<Input value={name} onChange={e=>setName(e.target.value)} required maxLength={200} disabled={locked}/></Label><Label className="grid gap-2">Email<Input type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} disabled={locked}/></Label><Label className="grid gap-2">Phone<Input type="tel" value={phone} onChange={e=>setPhone(e.target.value)} maxLength={100} disabled={locked}/></Label><p className="text-xs text-muted-foreground">Email or phone is required. Booking contact details do not automatically bind a CRM customer.</p></>}
          <Button type="submit" disabled={locked||!start}>{move?"Confirm move":"Confirm booking"}</Button>
          <p className="text-xs text-muted-foreground">Availability is advisory until the server confirms the write. Existing linked visits are protected after work starts.</p>
        </form>}
      </Card>
      <Card className="space-y-3 p-4 md:p-6">
        <h2 className="text-lg font-semibold">Bookings in range</h2>
        {list.isFetching&&<p role="status">Loading bookings…</p>}<ErrorNotice error={list.error}/>
        {listUrl&&<Button variant="outline" disabled={locked||list.isFetching} onClick={()=>void list.refetch()}>Refresh bookings</Button>}
        {list.isSuccess&&list.data.length===0&&<p>No bookings in this range.</p>}
        {(list.isSuccess?list.data:[]).map(row=><article className="space-y-2 rounded border p-3" key={row.id}>
          <p className="font-medium">{showTime(row.startsAt)} – {showTime(row.endsAt)}</p>
          <p className="break-all text-xs text-muted-foreground">{row.id} · v{row.version}</p>
          <p>{row.status} · {row.priceCents===null?"Price unavailable":quoteMoney(row.priceCents,row.currency)}</p>
          {!locked&&!list.isFetching&&bookingQuotesHref(row.id,companyId)&&<Button asChild variant="outline"><a href={bookingQuotesHref(row.id,companyId)!}>View linked quotes</a></Button>}
          {row.status==="confirmed"&&<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={locked||list.isFetching||!row.serviceId||!row.staffUserId} onClick={()=>chooseMove(row)}>Move</Button><Button variant="outline" disabled={locked||list.isFetching} onClick={()=>{setCancel(row);setMove(null);clearSlots();setReason("");}}>Cancel booking</Button></div>}
        </article>)}
        <div className="flex gap-2">{offset>0&&<Button variant="outline" disabled={locked} onClick={()=>setOffset(offset-100)}>Previous</Button>}{list.isSuccess&&list.data.length===100&&offset<1000000&&<Button variant="outline" disabled={locked} onClick={()=>setOffset(offset+100)}>More bookings</Button>}</div>
        {cancel&&<form className="space-y-3 rounded border p-3" onSubmit={e=>{e.preventDefault();attempt(()=>cancelOperation(cancel,reason,crypto.randomUUID()));}}><p className="break-all">Confirm cancellation of {cancel.id}?</p><Label className="grid gap-2">Reason (optional)<Input maxLength={500} value={reason} disabled={locked} onChange={e=>setReason(e.target.value)}/></Label><div className="flex gap-2"><Button type="submit" disabled={locked}>Confirm cancellation</Button><Button type="button" variant="outline" disabled={locked} onClick={()=>setCancel(null)}>Back</Button></div></form>}
      </Card>
    </div>
  </div>;
}
export default function BusinessBookingsPage(){
  const companies=useQuery({queryKey:["/api/auth/companies"],queryFn:()=>read<Companies>("/api/auth/companies"),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  if(companies.isPending)return <p role="status">Checking company…</p>;
  if(companies.isError)return <div className="space-y-3"><ErrorNotice error={companies.error}/><Button onClick={()=>void companies.refetch()}>Try again</Button></div>;
  const active=companies.data?.companies.find(c=>c.id===companies.data?.activeCompanyId);
  if(!active||!canRemoveCustomer(active.role))return <p role="alert">A company owner or administrator is required to manage bookings.</p>;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch{return <p role="alert">Your company or user session changed. Reload the bookings workspace.</p>;}
  return <Workspace key={active.id+":"+actorId} companyId={active.id} actorId={actorId}/>;
}
