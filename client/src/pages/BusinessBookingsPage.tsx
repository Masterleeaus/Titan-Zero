import { useEffect, useRef, useState, type FormEvent } from "react";
import { AuthStorage } from "@/lib/auth-storage";
import { workspaceActorId, checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { BookingHandoff } from "@/components/business/BookingHandoff";
import { BookingReferenceHandoff } from "@/components/business/BookingReferenceHandoff";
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
import { bookingBase, bookingRows, calendarRows, range, listPath, availabilityPath, checkedAvailability, createOperation, moveOperation, cancelOperation, slotLabel, canDiscardBookingRetry, verifyBookingReceipt, bookingHoldsPath, holdRequest, verifyHoldReceipt, releaseHoldPath, createHeldOperation, type BookingHold, type Calendar, type Booking, type Availability, reviewedSelectionMatches, type ReviewedSelection, type Operation } from "@/lib/business-booking-form";

import { checkedSeries, createSeriesOperation, repeatCountLimit, seriesPath, seriesReadPath, verifySeriesReceipt, type BookingSeries, type RepeatEvery } from "@/lib/business-booking-series";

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
  const [repeatEvery,setRepeatEvery]=useState<"once"|RepeatEvery>("once"),[repeatCount,setRepeatCount]=useState(4);
  const [activeSeries,setActiveSeries]=useState<string|null>(null),[seriesFrom,setSeriesFrom]=useState(1),[seriesReason,setSeriesReason]=useState("");
  const [seriesBusy,setSeriesBusy]=useState(false),seriesSending=useRef(false);
  const [move,setMove]=useState<Booking|null>(null),[cancel,setCancel]=useState<Booking|null>(null),[reason,setReason]=useState("");
  const [selection,setSelection]=useState<ReviewedSelection|null>(null),[start,setStart]=useState("");
  const [error,setError]=useState<unknown>(null),[notice,setNotice]=useState("");
  const [pending,setPending]=useState<Operation|null>(null);
  const pendingRef=useRef<Operation|null>(null);
  const [held,setHeld]=useState<{receipt:BookingHold;selection:ReviewedSelection}|null>(null);
  const [holdBusy,setHoldBusy]=useState(false);
  const holdSending=useRef(false);
  // A known reservation is not itself a booking. Abandoning the tab lets the server expire it.
  useEffect(()=>{
    if(!held)return;
    const timeout=window.setTimeout(()=>{
      setHeld(current=>current===held?null:current);
      setNotice("Temporary reservation expired. Search again before making a new booking.");
      setSelection(null);setStart("");
    },Math.max(0,Date.parse(held.receipt.expiresAt)-Date.now()));
    return ()=>window.clearTimeout(timeout);
  },[held]);
  const sending=useRef(false);
  const reconciling=useRef(false);
  const [reconcileBusy,setReconcileBusy]=useState(false),[reviewed,setReviewed]=useState<Operation|null>(null);
  const calendars=useQuery({queryKey:["booking-calendars",companyId,actorId],enabled:scopeValid,queryFn:async()=>calendarRows((await read<{data:Calendar[]}>(bookingBase+"/calendars",companyId,actorId)).data),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const services=useQuery({queryKey:["booking-services",companyId,actorId],enabled:scopeValid,queryFn:async()=>scopedRows((await read<{data:Service[]}>(servicesPath+"?includeInactive=false",companyId,actorId)).data,companyId).filter(s=>s.active),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const staff=useQuery({queryKey:["booking-staff",companyId,actorId,staffSearch,staffOffset],enabled:scopeValid,queryFn:async()=>eligibleStaff((await read<{data:Staff[]}>(staffSearchPath(staffSearch,staffOffset),companyId,actorId)).data,companyId),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const calendar=calendars.isSuccess?calendars.data.find(c=>c.id===calendarId):undefined;
  const service=services.isSuccess?services.data.find(s=>s.id===serviceId):undefined;
  const selectedStaff=staff.isSuccess?staff.data.find(s=>s.id===staffId):undefined;
  const unassignedMove=move!==null&&move.staffUserId===null;
  const staffChoiceReady=unassignedMove|| (!!selectedStaff&&!staff.isFetching);
  const staffChoiceId=unassignedMove?null:selectedStaff?.id;
  let listUrl:string|null=null;
  try { if(calendar)listUrl=listPath(calendar.id,from,to,offset); } catch { /* invalid range: no request */ }
  const list=useQuery({queryKey:["booking-list",companyId,actorId,listUrl],enabled:scopeValid&&!!listUrl,queryFn:async()=>bookingRows((await read<{data:Booking[]}>(listUrl!,companyId,actorId)).data,calendarId),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const availability=useQuery({queryKey:["booking-availability",companyId,actorId,selection],enabled:scopeValid&&!!selection&&!!calendar,queryFn:async()=>checkedAvailability(await read<Availability>(availabilityPath(selection!),companyId,actorId),selection!,calendar!.timezone),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const seriesQuery=useQuery({queryKey:["booking-series",companyId,actorId,activeSeries,calendarId],enabled:scopeValid&&!!activeSeries&&!!calendar,queryFn:async()=>checkedSeries(await read<BookingSeries>(seriesReadPath(activeSeries!),companyId,actorId),calendarId,activeSeries!),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const clearSlots=()=>{setSelection(null);setStart("");};
  const refresh=async()=>{clearSlots();await Promise.all([client.invalidateQueries({queryKey:["booking-list",companyId]}),client.invalidateQueries({queryKey:["business-quotes",companyId]}),client.invalidateQueries({queryKey:["business-jobs",companyId]}),client.invalidateQueries({queryKey:["business-visits",companyId]})]);};
  const mutation=useMutation({mutationFn:async(op:Operation)=>{
    const response=await apiRequest(op.method,op.path,op.body,{expectedCompanyId:companyId,expectedActorId:actorId,idempotencyKey:op.key});
    const data=await response.json();
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
    if(op.path===seriesPath){
      if(!calendar)throw new Error("Calendar changed. Reconcile the repeating booking.");
      return {kind:"series" as const,series:verifySeriesReceipt(data as BookingSeries,op,calendarId,calendar.timezone)};
    }
    return {kind:"single" as const,row:verifyBookingReceipt(data as Booking,op,calendarId)};
  },onSuccess:async(receipt)=>{
    pendingRef.current=null;setHeld(null);setPending(null);setReviewed(null);setMove(null);setCancel(null);setReason("");
    if(receipt.kind==="series"){setNotice(receipt.series.appointments.length+" repeat bookings confirmed.");setActiveSeries(receipt.series.seriesId);setSeriesFrom(1);setSeriesReason("");setRepeatEvery("once");}
    else setNotice("Booking "+receipt.row.id+" — "+receipt.row.status+".");
    setName("");setEmail("");setPhone("");await refresh();
  },onError:async()=>{clearSlots();await client.invalidateQueries({queryKey:["booking-list",companyId]});},onSettled:()=>{sending.current=false;},retry:false});
  const locked=!scopeValid||!!pending||mutation.isPending||seriesBusy||!!held||holdBusy;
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
    if(!scopeValid||!currentBookingScope(companyId,actorId)||sending.current||reconciling.current||seriesSending.current||holdSending.current)return;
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
      if(locked||!calendar||!service||!staffChoiceReady||calendars.isFetching||services.isFetching)throw new Error("Choose a current calendar, service and staff member.");
      const next:ReviewedSelection={calendarId:calendar.id,serviceId:service.id,staffUserId:unassignedMove?null:selectedStaff!.id,...(move?{moveBookingId:move.id}:{}),...range(from,to),durationMinutes:move?(Date.parse(move.endsAt)-Date.parse(move.startsAt))/60000:service.durationMinutes,serviceVersion:move?null:service.version};
      if(!reviewedSelectionMatches(next,service,move))throw new Error("Service changed. Search for availability again.");
      availabilityPath(next);setStart("");setSelection(next);
      if(selection&&selection.serviceVersion===next.serviceVersion&&availabilityPath(selection)===availabilityPath(next))void availability.refetch();
    }catch(e){clearSlots();setError(e);}
  };
  const chooseMove=(row:Booking)=>{setRepeatEvery("once");setMove(row);setCancel(null);setServiceId(row.serviceId??"");setStaffId(row.staffUserId??"");setStaffSearch("");setStaffOffset(0);clearSlots();setNotice("");};
  const ready=!!selection&&!!calendar&&!!service&&staffChoiceReady&&availability.isSuccess&&!availability.isFetching&&!calendars.isFetching&&!services.isFetching&&selection.calendarId===calendar.id&&reviewedSelectionMatches(selection,service,move)&&selection.staffUserId===staffChoiceId;
  const serviceReviewChanged=!!selection&&!move&&!services.isFetching&&!reviewedSelectionMatches(selection,service,null);
  const heldReady=!!held&&!!calendar&&!!selectedStaff&&!calendars.isFetching&&!services.isFetching&&!staff.isFetching&&calendar.id===held.selection.calendarId&&selectedStaff.id===held.selection.staffUserId&&reviewedSelectionMatches(held.selection,service,null);
  const availableSlots=ready?(availability.data?.slots??[]):[];
  const submitSlot=(event:FormEvent)=>{
    event.preventDefault();
    if(!ready||!selection||!calendar||!availability.data)return;
    attempt(()=>move?moveOperation(move,availability.data!,selection,calendar.timezone,start,crypto.randomUUID()):
      repeatEvery==="once"?createOperation(availability.data!,selection,calendar.timezone,start,{name,email,phone},crypto.randomUUID()):
      createSeriesOperation(availability.data!,selection,calendar.timezone,start,{name,email,phone},repeatEvery,repeatCount,crypto.randomUUID()));
  };
  const seriesReady=seriesQuery.isSuccess&&!seriesQuery.isFetching&&seriesQuery.data.seriesId===activeSeries;
  const cancelTargets=seriesReady?seriesQuery.data.appointments.filter(row=>row.seriesIndex>=seriesFrom&&Date.parse(row.startsAt)>Date.now()&&(row.status==="confirmed"||row.status==="waitlisted")):[];
  const submitSeriesCancel=async(event:FormEvent)=>{
    event.preventDefault();
    if(locked||seriesSending.current||holdSending.current||sending.current||!seriesReady||!activeSeries||!cancelTargets.length||!currentBookingScope(companyId,actorId))return;
    const seriesId=activeSeries, expectedVisits=cancelTargets.map(row=>({id:row.id,version:row.version}));
    seriesSending.current=true;setSeriesBusy(true);setNotice("");setError(null);
    try{
      const response=await apiRequest("POST",seriesReadPath(seriesId)+"/cancel",{fromVisit:seriesFrom,expectedVisits,...(seriesReason.trim()?{reason:seriesReason.trim()}: {})},{expectedCompanyId:companyId,expectedActorId:actorId});
      const current=checkedSeries(await response.json() as BookingSeries,calendarId,seriesId);
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      if(expectedVisits.some(target=>!current.appointments.some(row=>row.id===target.id&&row.status==="cancelled"&&row.version===target.version+1)))throw new Error("Cancellation response is uncertain. Reload and review the current series.");
      setNotice(expectedVisits.length+" future visits cancelled.");setSeriesReason("");
    }catch(e){setError(new Error((e instanceof Error?e.message:"Cancellation uncertain.")+" Review the refreshed series before trying again."));}
    finally{try{await seriesQuery.refetch();await refresh();}finally{seriesSending.current=false;setSeriesBusy(false);}}
  };
  const reserveSlot=async()=>{
    if(locked||repeatEvery!=="once"||seriesSending.current||!ready||move||!selection||!calendar||!availability.data||!start||
      holdSending.current||pendingRef.current||!currentBookingScope(companyId,actorId))return;
    try{
      const requested=holdRequest(availability.data,selection,calendar.timezone,start);
      const snapshot=Object.freeze({...selection});
      holdSending.current=true;setHoldBusy(true);setError(null);setNotice("");
      const response=await apiRequest("POST",bookingHoldsPath,requested,{expectedCompanyId:companyId,expectedActorId:actorId});
      const receipt=verifyHoldReceipt(await response.json() as BookingHold,requested);
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      setHeld({receipt,selection:snapshot});
      clearSlots();
      setNotice("Time temporarily reserved. No booking has been created.");
    }catch(e){
      clearSlots();setError(e);
      setNotice("No reservation was confirmed in this tab. If the request reached the server, any unclaimed reservation expires automatically. Search again; do not assume a booking was made.");
    }finally{holdSending.current=false;setHoldBusy(false);}
  };
  const releaseReservation=async()=>{
    if(!held||holdSending.current||pendingRef.current||!currentBookingScope(companyId,actorId))return;
    holdSending.current=true;setHoldBusy(true);setError(null);
    try{
      const response=await apiRequest("POST",releaseHoldPath(held.receipt.id),{},{expectedCompanyId:companyId,expectedActorId:actorId});
      const result=await response.json() as {released?:boolean};
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      if(result?.released!==true)throw new Error("Reservation release receipt unavailable.");
      setHeld(null);clearSlots();setNotice("Temporary reservation released. Search for availability again.");
    }catch(e){setError(e);setNotice("Release not confirmed. You can retry release or wait for the reservation to expire.");}
    finally{holdSending.current=false;setHoldBusy(false);}
  };
  const confirmReservation=(event:FormEvent)=>{
    event.preventDefault();
    if(!held||holdBusy||pendingRef.current||mutation.isPending)return;
    try{
      if(!heldReady)throw new Error("Reserved slot no longer matches the current service, calendar or staff. Release the reservation or wait for expiry, then search again.");
      execute(createHeldOperation(held.receipt,held.selection,{name,email,phone},crypto.randomUUID()));
    }catch(e){setError(e);}
  };
  const showTime=(value:string)=>slotLabel(value,calendar?.timezone??"UTC");
  if(!scopeValid)return <p role="alert">Your company or user session changed. Reload the bookings workspace.</p>;
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-semibold">Bookings</h1><p className="text-muted-foreground">Find availability, confirm a booking, move it or cancel it. Prices and booking conflicts are checked by the server.</p></header>
    {suggestionsApplied&&<p role="status" className="rounded border p-3 text-sm">Available setup choices were preselected from your saved records. Review or change them, then find available slots. Nothing has been booked.</p>}
    <ErrorNotice error={error}/><ErrorNotice error={mutation.error}/>{notice&&<p role="status">{notice}</p>}
    {pending&&<Card className="space-y-3 p-4">
      <p role="status">{mutation.isPending?"Submitting booking…":"The request outcome is uncertain or was rejected. Retry the identical request, or reconcile the booking list before starting a new operation."}</p>
      {pending.path===seriesPath&&<p className="text-sm text-muted-foreground">A repeating booking can extend beyond the current list range. Keep the same retry unless you have checked the first visit and linked series for duplicates.</p>}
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
    <BookingReferenceHandoff companyId={companyId} actorId={actorId} disabled={locked}/>
    <Card className="space-y-4 p-4 md:p-6">
      <h2 className="text-lg font-semibold">Calendar and date range</h2>
      <ErrorNotice error={calendars.error}/><ErrorNotice error={services.error}/><ErrorNotice error={staff.error}/>
      {calendars.isError&&<Button variant="outline" disabled={locked} onClick={()=>void calendars.refetch()}>Reload calendars</Button>}
      <Label className="grid gap-2">Calendar<select className={selectClass} value={calendarId||""} disabled={locked||calendars.isFetching} onChange={e=>{setupChoicesUsed.current=true;setCalendarId(Number(e.target.value));setActiveSeries(null);setOffset(0);setMove(null);setCancel(null);clearSlots();}}><option value="">Select calendar</option>{(calendars.isSuccess?calendars.data:[]).map(c=><option key={c.id} value={c.id}>{c.name} · {c.timezone}</option>)}</select></Label>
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
          {move&&<p className="text-sm">The move keeps the original {(Date.parse(move.endsAt)-Date.parse(move.startsAt))/60000}-minute booking length and price.</p>}
          {unassignedMove?<p role="status">This booking has no assigned staff. Booking staff remains unassigned; any linked visit moves only if the server confirms it can be moved safely.</p>:<>
          <Label className="grid gap-2">Find staff<Input value={staffSearch} maxLength={100} disabled={locked} onChange={e=>{setupChoicesUsed.current=true;setStaffSearch(e.target.value);setStaffOffset(0);if(!move)setStaffId("");clearSlots();}}/></Label>
          <Label className="grid gap-2">Staff<select className={selectClass} disabled={locked||!!move||staff.isFetching} value={selectedStaff?.id??""} onChange={e=>{setupChoicesUsed.current=true;setStaffId(e.target.value);clearSlots();}}><option value="">Select active staff</option>{(staff.isSuccess?staff.data:[]).map(s=><option key={s.id} value={s.id}>{s.name||s.id.slice(0,8)}</option>)}</select></Label>
          {move&&!selectedStaff&&<p className="text-sm">Find the originally assigned staff member in the current active directory.</p>}
          <div className="flex gap-2">{staffOffset>0&&<Button type="button" variant="outline" disabled={locked} onClick={()=>{setupChoicesUsed.current=true;setStaffOffset(staffOffset-100);if(!move)setStaffId("");clearSlots();}}>Previous staff</Button>}{staff.isSuccess&&staff.data.length===100&&staffOffset<100000&&<Button type="button" variant="outline" disabled={locked} onClick={()=>{setupChoicesUsed.current=true;setStaffOffset(staffOffset+100);if(!move)setStaffId("");clearSlots();}}>More staff</Button>}</div>
          </>}
          <Button type="submit" disabled={locked||!calendar||!service||!staffChoiceReady||availability.isFetching||calendars.isFetching||services.isFetching}>Find available slots</Button>
        </form>
        {availability.isFetching&&<p role="status">Checking real availability…</p>}<ErrorNotice error={availability.error}/>
        {serviceReviewChanged&&!held&&<p role="alert">The service changed since this search. Find available slots again.</p>}
        {ready&&availableSlots.length===0&&!held&&<p>No available slots in this range.</p>}
        {held&&<form className="space-y-3 rounded border p-3" onSubmit={confirmReservation}>
          <h3 className="font-medium">Time reserved temporarily</h3>
          <p>{showTime(held.receipt.startsAt)} – {showTime(held.receipt.endsAt)}</p>
          <p className="text-sm" role="status">Expires {showTime(held.receipt.expiresAt)}. No booking or customer message has been created.</p>
          <Label className="grid gap-2">Customer name<Input value={name} onChange={e=>setName(e.target.value)} required maxLength={200} disabled={holdBusy||!!pending||mutation.isPending}/></Label>
          <Label className="grid gap-2">Email<Input type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} disabled={holdBusy||!!pending||mutation.isPending}/></Label>
          <Label className="grid gap-2">Phone<Input type="tel" value={phone} onChange={e=>setPhone(e.target.value)} maxLength={100} disabled={holdBusy||!!pending||mutation.isPending}/></Label>
          <p className="text-xs text-muted-foreground">Email or phone is required. The reservation is only availability, not a confirmed booking.</p>
          {!heldReady&&<p role="status">The current service, calendar or staff review is unavailable or changed. Confirmation is unavailable; release the reservation or wait for expiry, then search again.</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!heldReady||holdBusy||!!pending||mutation.isPending}>Confirm reserved booking</Button>
            <Button type="button" variant="outline" disabled={holdBusy||!!pending||mutation.isPending} onClick={()=>void releaseReservation()}>Release reservation</Button>
          </div>
        </form>}
        {!held&&ready&&availableSlots.length>0&&<form className="space-y-3" onSubmit={submitSlot}>
          <Label className="grid gap-2">Available slot<select className={selectClass} required value={start} disabled={locked} onChange={e=>setStart(e.target.value)}><option value="">Select a slot</option>{availableSlots.map(s=><option key={s.start} value={s.start}>{showTime(s.start)} – {showTime(s.end)}</option>)}</select></Label>
          {!move&&<><Label className="grid gap-2">Customer name<Input value={name} onChange={e=>setName(e.target.value)} required maxLength={200} disabled={locked}/></Label><Label className="grid gap-2">Email<Input type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} disabled={locked}/></Label><Label className="grid gap-2">Phone<Input type="tel" value={phone} onChange={e=>setPhone(e.target.value)} maxLength={100} disabled={locked}/></Label><p className="text-xs text-muted-foreground">Email or phone is required. Booking contact details do not automatically bind a CRM customer.</p></>}
          {!move&&<div className="space-y-2 rounded border p-3">
            <Label className="grid gap-2">Repeat<select className={selectClass} value={repeatEvery} disabled={locked} onChange={e=>{
              const every=e.target.value as "once"|RepeatEvery;setRepeatEvery(every);
              if(every!=="once")setRepeatCount(n=>Math.min(n,repeatCountLimit(every)));
            }}><option value="once">One booking</option><option value="week">Weekly</option><option value="fortnight">Fortnightly</option><option value="four_weeks">Every four weeks</option></select></Label>
            {repeatEvery!=="once"&&<><Label className="grid gap-2">Number of visits, including first<Input type="number" min={2} max={repeatCountLimit(repeatEvery)} step={1} value={repeatCount} required disabled={locked} onChange={e=>setRepeatCount(Number(e.target.value))}/></Label><p className="text-xs text-muted-foreground">Every visit keeps the selected local time. The server checks all visits before booking any of them; one conflict prevents the entire series.</p></>}
          </div>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={locked||!start}>{move?"Confirm move":repeatEvery==="once"?"Confirm booking":"Confirm "+repeatCount+" repeat bookings"}</Button>
            {!move&&repeatEvery==="once"&&<Button type="button" variant="outline" disabled={locked||!start} onClick={()=>void reserveSlot()}>Reserve slot for 10 minutes</Button>}
          </div>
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
          {row.seriesId&&<Button type="button" variant="outline" disabled={locked||list.isFetching} onClick={()=>{try{seriesReadPath(row.seriesId!);setActiveSeries(row.seriesId!);setSeriesFrom(1);setSeriesReason("");}catch(e){setError(e);}}}>View repeating booking · visit {row.seriesIndex}</Button>}
          {!locked&&!list.isFetching&&bookingQuotesHref(row.id,companyId)&&<Button asChild variant="outline"><a href={bookingQuotesHref(row.id,companyId)!}>View linked quotes</a></Button>}
          {row.status==="confirmed"&&<BookingHandoff scope={{companyId,actorId}} booking={row} disabled={locked||list.isFetching}/>}
          {row.status==="confirmed"&&<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={locked||list.isFetching||!row.serviceId} onClick={()=>chooseMove(row)}>Move</Button><Button variant="outline" disabled={locked||list.isFetching} onClick={()=>{setCancel(row);setMove(null);clearSlots();setReason("");}}>Cancel booking</Button></div>}
        </article>)}
        <div className="flex gap-2">{offset>0&&<Button variant="outline" disabled={locked} onClick={()=>setOffset(offset-100)}>Previous</Button>}{list.isSuccess&&list.data.length===100&&offset<1000000&&<Button variant="outline" disabled={locked} onClick={()=>setOffset(offset+100)}>More bookings</Button>}</div>
        {activeSeries&&<section className="space-y-3 rounded border p-3" aria-label="Repeating booking details">
          <div className="flex flex-wrap items-center gap-3"><h3 className="font-medium">Repeating booking details</h3><Button type="button" variant="outline" disabled={locked} onClick={()=>setActiveSeries(null)}>Close series</Button><Button type="button" variant="outline" disabled={locked||seriesQuery.isFetching} onClick={()=>void seriesQuery.refetch()}>Refresh series</Button></div>
          {seriesQuery.isFetching&&<p role="status">Loading repeat visits…</p>}<ErrorNotice error={seriesQuery.error}/>
          {seriesReady&&<><ol className="space-y-1 text-sm">{seriesQuery.data.appointments.map(row=><li key={row.id}>Visit {row.seriesIndex}: {showTime(row.startsAt)} · {row.status}</li>)}</ol>
            <form className="space-y-2" onSubmit={submitSeriesCancel}><Label className="grid gap-2">Cancel future visits from<select className={selectClass} disabled={locked} value={seriesFrom} onChange={e=>setSeriesFrom(Number(e.target.value))}>{seriesQuery.data.appointments.map(row=><option key={row.id} value={row.seriesIndex}>Visit {row.seriesIndex}</option>)}</select></Label>
              <Label className="grid gap-2">Cancellation reason (optional)<Input maxLength={500} value={seriesReason} disabled={locked} onChange={e=>setSeriesReason(e.target.value)}/></Label>
              <p className="text-sm">{cancelTargets.length} future visit{cancelTargets.length===1?"":"s"} will be cancelled. Started and already cancelled visits are excluded.</p>
              <Button type="submit" variant="outline" disabled={locked||!cancelTargets.length}>Confirm cancellation of {cancelTargets.length} future visits</Button>
            </form></>}
        </section>}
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
