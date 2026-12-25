import { readNativeVisitMarker, prepareNativeVisit, confirmNativeVisit, sameNativeVisitMarker, type NativeVisitMarker } from "@/lib/native-visit-recovery";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { bookingToPaymentView } from "@/lib/booking-to-payment-view";
import { dispatchPreviewPath, validatedDispatchCandidate, dispatchReasons, type DispatchScope } from "@/lib/visit-dispatch-preview";
import { linkedRecord } from "@/lib/business-record-links";
import { BusinessRecordLink } from "@/components/business/BusinessRecordLink";
import JobCompletionReviewPanel from "@/components/business/JobCompletionReviewPanel";
import JobIntakeWorkspace from "@/components/job-intake/JobIntakeWorkspace";
import FieldCaptureWorkspace from "@/components/field-capture/FieldCaptureWorkspace";
import JobCompetencyPanel from "@/components/workforce/JobCompetencyPanel";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { customerPath, scopedRows, canRemoveCustomer, type CustomerDetail } from "@/lib/customer-directory";
import { quoteMoney } from "@/lib/business-quote-form";
import { jobsPath, jobDetailPath, verifiedJobDetail, jobMutationRequest, verifyJobMutationReceipt, staffSearchPath, eligibleStaff, selectedStaffAssignment, visitInterval, visitStatusPayload, jobVisitPagePath, validatedJobVisitPage, visitActions, jobClosed, type Job, type Visit, type JobStatus, type VisitStatus, type Staff, type JobMutation, jobCostBuckets, jobCostInputs, jobFinancialPath, validatedJobFinancialSummary, costAssessmentPayload, verifiedCostAssessmentReceipt, jobFinancialMoney, jobScheduledTime, type JobFinancialSummary, type JobWorkload } from "@/lib/business-job-form";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; name: string | null; role: string | null }> };
type Operation = JobMutation;
const labels: Record<string,string> = { scheduled:"Mark scheduled", arrived:"Record arrival", in_progress:"Start work", completed:"Complete", cancelled:"Cancel", draft:"Draft" };
type JobScope={companyId:string;actorId:string};
function verifyScope(scope:JobScope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.companyId,scope.actorId);}
async function read<T>(path:string,scope?:JobScope):Promise<T>{
  if(scope)verifyScope(scope);
  const data=await(await apiRequest("GET",path,undefined,scope?{expectedCompanyId:scope.companyId,expectedActorId:scope.actorId}:undefined)).json() as T;
  if(scope)verifyScope(scope);
  return data;
}
function ErrorNotice({error}:{error:unknown}){return error?<p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{error instanceof Error?error.message:"Request failed."}</p>:null;}
const localTime=(value:string|null)=>value?new Date(value).toLocaleString():"—";
function DispatchPreviewPanel({scope,actorId,search,disabled}:{scope:DispatchScope;actorId:string;search:string;disabled:boolean}){
  const [requested,setRequested]=useState(false);
  const query=useQuery({
    queryKey:["visit-dispatch-preview",scope.companyId,actorId,scope.jobId,scope.visitId,scope.staffId,scope.scheduledStart,scope.scheduledEnd,scope.offset,search.trim()],
    queryFn:async()=>validatedDispatchCandidate((await read<{data:unknown}>(dispatchPreviewPath(scope,search),{companyId:scope.companyId,actorId})).data,scope),
    enabled:false,retry:false,staleTime:0,gcTime:0
  });
  const current=requested&&query.isFetchedAfterMount&&query.isSuccess&&!query.isFetching?query.data:null;
  return <section className="rounded border p-3 space-y-2 text-sm" aria-label="Dispatch availability preview">
    <Button type="button" variant="outline" disabled={disabled||query.isFetching} onClick={()=>{setRequested(true);void query.refetch();}}>
      {query.isFetching?"Checking dispatch…":"Check dispatch availability"}
    </Button>
    {requested&&query.isError&&<ErrorNotice error={query.error}/>}
    {current&&<div role="status" className="space-y-2">
      <p className="font-medium">{current.availability==="blocked"?"Conflict found":current.availability==="review_required"?"Review required":"No conflict observed in checked records"}</p>
      {current.reasons.length>0&&<ul className="list-disc pl-5">{current.reasons.map(reason=><li key={reason}>{dispatchReasons[reason]}</li>)}</ul>}
      {current.travelGaps.map(leg=><p key={leg.direction}>
        {leg.direction==="previous"?"From prior visit":"To next visit"}: {Math.round(leg.gapMinutes*10)/10} min scheduled gap — {leg.siteRelation==="same_recorded_property"?"same recorded property":leg.siteRelation==="different_recorded_property"?"different property; travel time unverified":"property unknown; travel time unverified"}
      </p>)}
      <p className="text-xs text-muted-foreground">Snapshot of recorded visits, bookings, holds, hours and leave. Neighbouring field visits checked within 24 hours; route durations and competency are not verified here.</p>
    </div>}
    <p className="text-xs text-muted-foreground">Advisory only. Review findings before assigning; existing server assignment checks still apply.</p>
  </section>;
}
function VisitEditor({job,visit,actorId,busy,perform}:{job:Job;visit:Visit;actorId:string;busy:boolean;perform:(op:Operation)=>void}){
  const [userId,setUserId]=useState(visit.assignedUserId??"");
  const [search,setSearch]=useState("");
  const [offset,setOffset]=useState(0);
  const staff=useQuery({
    queryKey:["business-staff",job.companyId,actorId,search.trim(),offset],
    queryFn:async()=>eligibleStaff((await read<{data:Staff[]}>(staffSearchPath(search,offset),{companyId:job.companyId,actorId})).data,job.companyId),
    staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,retry:false
  });
  const staffRows=staff.isSuccess&&staff.isFetchedAfterMount?staff.data:[];
  const selected=staffRows.find(s=>s.id===userId);
  const assigned=staffRows.find(s=>s.id===visit.assignedUserId);
  const changeSearch=(value:string)=>{setSearch(value);setOffset(0);setUserId("");};
  const changePage=(value:number)=>{setOffset(value);setUserId("");};
  const [note,setNote]=useState("");
  const [confirm,setConfirm]=useState<Exclude<VisitStatus,"scheduled">|null>(null);
  const [error,setError]=useState<Error|null>(null);
  const run=(work:()=>Operation)=>{setError(null);try{if(!busy)perform(work());}catch(e){setError(e instanceof Error?e:new Error("Invalid request"));}};
  return <article className="space-y-3 rounded border p-4">
    <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{localTime(visit.scheduledStart)} – {localTime(visit.scheduledEnd)}</h3><span>{visit.status.replaceAll("_"," ")}</span></div>
    <p className="text-sm break-all">Assigned staff: {assigned?(assigned.name||assigned.id):visit.assignedUserId?"Assigned — not in current staff results":"Unassigned"}</p>
    {visit.arrivedAt&&<p className="text-sm">Arrival: {localTime(visit.arrivedAt)}</p>}
    {visit.completedAt&&<p className="text-sm">Completed: {localTime(visit.completedAt)}</p>}
    {visit.techNotes&&<p className="whitespace-pre-wrap break-words rounded bg-muted p-3 text-sm">{visit.techNotes}</p>}
    {!jobClosed(job.status)&&visit.status==="scheduled"&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();if(!staff.isSuccess||!staff.isFetchedAfterMount||staff.isFetching)return;run(()=>({kind:"visit-assignment",jobId:job.id,visitId:visit.id,body:selectedStaffAssignment(staffRows,userId)}));}}>
      <Label className="grid gap-2">Find staff<Input value={search} onChange={e=>changeSearch(e.target.value)} className="h-11" maxLength={100} placeholder="Search by name" disabled={busy}/></Label>
      {staff.isFetching&&<p role="status" className="text-sm">Checking eligible staff…</p>}
      <ErrorNotice error={staff.error}/>
      {staff.isError&&<Button type="button" variant="outline" onClick={()=>void staff.refetch()} disabled={busy}>Refresh staff</Button>}
      <Label className="grid gap-2">Staff member<select className="h-11 rounded border bg-background px-3" value={selected?.id??""} disabled={busy||staff.isFetching||!staff.isSuccess} onChange={e=>setUserId(e.target.value)}>
        <option value="">Select active staff</option>
        {staffRows.map(s=><option key={s.id} value={s.id}>{s.name||"Staff "+s.id.slice(0,8)} · {s.role}</option>)}
      </select></Label>
      {selected&&!staff.isFetching&&<DispatchPreviewPanel key={[job.companyId,actorId,job.id,visit.id,visit.scheduledStart,visit.scheduledEnd,selected.id,search.trim(),offset].join(":")} scope={{companyId:job.companyId,jobId:job.id,visitId:visit.id,scheduledStart:visit.scheduledStart,scheduledEnd:visit.scheduledEnd,staffId:selected.id,offset}} actorId={actorId} search={search} disabled={busy}/>}
      {staff.isSuccess&&staffRows.length===0&&<p className="text-sm text-muted-foreground">No matching active staff on this page.</p>}
      <div className="flex flex-wrap gap-2">
        {offset>0&&<Button type="button" variant="outline" disabled={busy||staff.isFetching} onClick={()=>changePage(offset-100)}>Previous staff</Button>}
        {staffRows.length===100&&offset<100000&&<Button type="button" variant="outline" disabled={busy||staff.isFetching} onClick={()=>changePage(offset+100)}>More staff</Button>}
        <Button type="submit" variant="outline" disabled={busy||staff.isFetching||!selected||!staff.isSuccess}>Assign staff</Button>
      </div>
      <p className="text-xs text-muted-foreground">Only active company members are shown. The server rechecks eligibility before assigning.</p>
    </form>}
    {job.status==="draft"&&visit.status==="scheduled"&&<p className="text-xs text-muted-foreground">Mark the job scheduled before recording arrival.</p>}
    {job.status==="scheduled"&&visit.status==="in_progress"&&<p className="text-xs text-muted-foreground">Start the parent job before completing the visit.</p>}
    {confirm?<form className="space-y-3 border-t pt-3" onSubmit={e=>{e.preventDefault();run(()=>({kind:"visit-status",jobId:job.id,visitId:visit.id,body:visitStatusPayload(confirm,note)}));}}>
      <p className="text-sm">Confirm: {labels[confirm]} this visit.</p>
      {confirm==="completed"&&<Label className="grid gap-2">Completion evidence / work performed<Textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={4000} required rows={4}/></Label>}
      <div className="flex gap-2"><Button type="submit" disabled={busy||(confirm==="completed"&&!note.trim())}>Confirm</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setConfirm(null)}>Back</Button></div>
    </form>:<div className="flex flex-wrap gap-2">{visitActions(job.status,visit).map(s=><Button key={s} variant="outline" disabled={busy} onClick={()=>setConfirm(s)}>{labels[s]}</Button>)}</div>}
    <ErrorNotice error={error}/>
  </article>;
}
function JobCostEditor({summary,actorId,busy,reload,onSaved}:{summary:JobFinancialSummary;actorId:string;busy:boolean;reload:()=>void;onSaved:(s:JobFinancialSummary)=>void}){
  const [estimated,setEstimated]=useState(()=>jobCostInputs(summary.estimated));
  const [actual,setActual]=useState(()=>jobCostInputs(summary.actual));
  const [error,setError]=useState<unknown>(null);
  const [confirmReload,setConfirmReload]=useState(false);
  const save=useMutation({mutationFn:async(payload:ReturnType<typeof costAssessmentPayload>)=>{
    const scope={companyId:summary.companyId,actorId};
    verifyScope(scope);
    const response=await apiRequest("PUT",jobFinancialPath(summary.jobId),payload,{expectedCompanyId:summary.companyId,expectedActorId:actorId});
    const body=await response.json();
    verifyScope(scope);
    return verifiedCostAssessmentReceipt(body.data,summary,payload);
  },onSuccess:onSaved,retry:false});
  const locked=busy||save.isPending;
  const submit=(e:FormEvent)=>{e.preventDefault();setError(null);try{
    if(!locked)save.mutate(costAssessmentPayload(summary,estimated,actual));
  }catch(e){setError(e);}};
  return <form className="space-y-3 border-t pt-4" onSubmit={submit}>
    <h3 className="font-semibold">Job cost assessment</h3>
    <p className="text-xs text-muted-foreground">Enter total costs in {summary.currency} excluding tax. Blank means unknown; enter 0 only when you know there was no cost. Use actual internal costs, not customer billing rates.</p>
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 text-sm">
      <span>Cost category</span><span>Estimated</span><span>Actual</span>
      {jobCostBuckets.map(bucket=><div className="contents" key={bucket}>
        <span className="capitalize">{bucket}</span>
        <Input aria-label={bucket+" estimated cost"} inputMode="decimal" maxLength={11} value={estimated[bucket]} disabled={locked} placeholder="Unknown" onChange={e=>setEstimated(v=>({...v,[bucket]:e.target.value}))}/>
        <Input aria-label={bucket+" actual cost"} inputMode="decimal" maxLength={11} value={actual[bucket]} disabled={locked} placeholder="Unknown" onChange={e=>setActual(v=>({...v,[bucket]:e.target.value}))}/>
      </div>)}
    </div>
    <ErrorNotice error={error??save.error}/>
    {save.isError&&<p className="text-sm text-muted-foreground">Check the latest recorded costs before retrying. Refreshing may replace unsaved edits.</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={locked||save.isError}>{save.isPending?"Saving…":"Save cost assessment"}</Button>
    <Button type="button" variant="outline" disabled={locked} onClick={()=>setConfirmReload(true)}>Reload costs</Button></div>
    {confirmReload&&<div role="alert" className="space-y-2 rounded border p-3"><p>Reload recorded costs and discard unsaved changes?</p><div className="flex gap-2"><Button type="button" disabled={locked} onClick={()=>{setConfirmReload(false);reload();}}>Discard and reload</Button><Button type="button" variant="outline" disabled={locked} onClick={()=>setConfirmReload(false)}>Keep editing</Button></div></div>}
  </form>;
}
function JobFinancialPanel({job,actorId,busy}:{job:Job;actorId:string;busy:boolean}){
  const client=useQueryClient();
  const key=["business-job-financial",job.companyId,actorId,job.id] as const;
  const query=useQuery({queryKey:key,queryFn:async()=>{
    const body=await read<{data:unknown}>(jobFinancialPath(job.id),{companyId:job.companyId,actorId});
    return validatedJobFinancialSummary(body.data,job.companyId,job.id);
  },staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:false,retry:false});
  const s=query.isSuccess&&query.isFetchedAfterMount?query.data:null;
  const [editorEpoch,setEditorEpoch]=useState(0);
  const [saved,setSaved]=useState(false);
  const reload=()=>{setSaved(false);void query.refetch().then(result=>{if(result.isSuccess)setEditorEpoch(v=>v+1);});};
  return <Card className="space-y-4 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Job finances and cost variance</h2>
    {query.isFetching&&<p role="status" className="text-sm">Checking recorded job finances…</p>}
    <ErrorNotice error={query.error}/>
    {query.isError&&<Button variant="outline" onClick={reload}>Reload job finances</Button>}
    {s&&<>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        {([["Approved quote (ex tax)",s.soldExTax],["Issued invoices (ex tax)",s.billedExTax],["Recorded receipts (gross)",s.collectedGross],["Estimated costs (ex tax)",s.estimatedTotal],["Actual costs (ex tax)",s.actualTotal],["Cost variance (actual − estimate)",s.variance],["Contribution vs approved quote",s.grossContribution]] as const).map(([label,value])=><div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{jobFinancialMoney(value,s.currency)}</dd></div>)}
      </dl>
      <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-sm" aria-label="Cost variance by category">
        <thead><tr className="text-left text-muted-foreground"><th scope="col" className="font-normal">Cost category</th><th scope="col" className="font-normal">Estimated</th><th scope="col" className="font-normal">Actual</th><th scope="col" className="font-normal">Variance (actual − estimate)</th></tr></thead>
        <tbody>{jobCostBuckets.map(bucket=><tr key={bucket}><th scope="row" className="capitalize font-normal">{bucket}</th><td>{jobFinancialMoney(s.estimated[bucket],s.currency)}</td><td>{jobFinancialMoney(s.actual[bucket],s.currency)}</td><td className="font-medium">{jobFinancialMoney(s.varianceByBucket[bucket],s.currency)}</td></tr>)}</tbody>
      </table></div>
      <p className="text-xs text-muted-foreground">A category shows Unknown variance until both its estimate and actual are recorded; unknown is never counted as zero.</p>
      <p className="text-xs text-muted-foreground">Receipts are recorded payments, not independent bank settlement. Contribution uses the approved quote and all six recorded cost categories; unrecorded variations and costs are not included.</p>
      {s.billingReconciliationRequired&&<p role="alert" className="text-sm text-destructive">Invoice and receipt evidence disagree. Reconcile the canonical records before relying on billing totals.</p>}
      {s.costReconciliationRequired&&<p role="alert" className="text-sm text-destructive">Recorded cost currency differs from the job. Reconcile before editing.</p>}
      {saved&&<p role="status" className="text-sm">Cost assessment saved and verified.</p>}
      {s.currency&&!s.costReconciliationRequired&&<JobCostEditor key={s.version+":"+s.currency+":"+editorEpoch} summary={s} actorId={actorId} busy={busy||query.isFetching} reload={reload} onSaved={row=>{client.setQueryData(key,row);setSaved(true);}}/>}
    </>}
  </Card>;
}
function BookingToPaymentPanel({job,actorId,busy}:{job:Job;actorId:string;busy:boolean}){
  const [requested,setRequested]=useState(false);
  useEffect(()=>{if(busy)setRequested(false);},[busy]);
  const query=useQuery({
    queryKey:["booking-to-payment",job.companyId,actorId,job.clientId,job.id,job.status,job.completedAt],
    enabled:false,retry:false,gcTime:0,
    queryFn:async()=>{
      const body=await read<{data:unknown}>(customerPath(job.clientId)+"/jobs/"+encodeURIComponent(job.id)+"/care-assessment",{companyId:job.companyId,actorId});
      return bookingToPaymentView(body.data,{companyId:job.companyId,clientId:job.clientId,jobId:job.id,jobStatus:job.status});
    },
  });
  const result=requested&&!busy&&!query.isFetching&&query.isSuccess?query.data:null;
  return <Card className="space-y-3 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Booking to payment</h2>
    <p className="text-sm text-muted-foreground">Review the recorded job and invoice stage. This assessment does not authorize actions or independently confirm payment settlement.</p>
    <Button type="button" variant="outline" disabled={busy||query.isFetching} onClick={()=>{setRequested(true);void query.refetch();}}>{query.isFetching?"Checking…":"Check journey status"}</Button>
    <ErrorNotice error={query.error}/>
    {requested&&query.isSuccess&&!query.isFetching&&!busy&&query.data===null&&<p className="text-sm text-muted-foreground">Journey assessment is not available on this server yet.</p>}
    {result&&<dl className="grid gap-2 text-sm" aria-live="polite">
      <div><dt className="text-muted-foreground">Current recorded stage</dt><dd className="font-medium">{result.label}</dd></div>
      <div><dt className="text-muted-foreground">Suggested next review</dt><dd>{result.next}</dd></div>
      <div><dt className="text-muted-foreground">Assessed</dt><dd>{localTime(result.assessedAt)}. Refresh before relying on this information.</dd></div>
    </dl>}
  </Card>;
}
function JobWorkloadSummary({workload:w}:{workload:JobWorkload}){
  return <section aria-label="Planned work for this job" className="space-y-2 rounded border p-3">
    <h3 className="font-semibold">Planned work across all visits</h3>
    <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
      {([["Assigned open visits",String(w.assignedVisits)],["Unassigned open visits",String(w.unassignedVisits)],["Staff assigned",String(w.assignedStaffCount)],
        ["Scheduled time, assigned",jobScheduledTime(w.assignedScheduledMinutes)],["Scheduled time, unassigned",jobScheduledTime(w.unassignedScheduledMinutes)],["Scheduled time, total",jobScheduledTime(w.totalScheduledMinutes)]] as const)
        .map(([label,value])=><div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd></div>)}
    </dl>
    {w.invalidIntervals>0&&<p role="status" className="text-sm">{w.invalidIntervals===1?"1 open visit has":w.invalidIntervals+" open visits have"} missing or invalid times, so scheduled time is unknown until the visit times are fixed.</p>}
    <p className="text-xs text-muted-foreground">Counts open visits only (completed and cancelled visits are left out). This is scheduled effort, not staff capacity, availability or permission to assign.</p>
  </section>;
}
function JobDetails({job,actorId,busy,perform,uncertain,recoveryBlocked}:{job:Job;actorId:string;busy:boolean;perform:(op:Operation)=>void;uncertain:boolean;recoveryBlocked:boolean}){
  const [start,setStart]=useState("");
  const [end,setEnd]=useState("");
  const [error,setError]=useState<Error|null>(null);
  const [confirm,setConfirm]=useState<Exclude<JobStatus,"draft">|null>(null);
  const [offset,setOffset]=useState(0);
  const visits=useQuery({queryKey:["business-visits",job.companyId,actorId,job.id,offset],queryFn:async()=>{
    const body=await read<{data:unknown}>(jobVisitPagePath(job.id,offset),{companyId:job.companyId,actorId});
    return validatedJobVisitPage(body.data,job.companyId,job.id,offset);
  },staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,retry:false});
  const customer=useQuery({queryKey:["job-customer",job.companyId,actorId,job.clientId],queryFn:async()=>{
    const row=scopedRows([(await read<{data:CustomerDetail}>(customerPath(job.clientId),{companyId:job.companyId,actorId})).data],job.companyId)[0];
    if(row.id!==job.clientId||scopedRows(row.properties,job.companyId).some(p=>p.clientId!==job.clientId))throw new Error("Customer changed.");
    return row;
  },retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const page=visits.isSuccess&&visits.isFetchedAfterMount?visits.data:null;
  const rows=page?.rows??[];
  const actions=page&&page.jobStatus===job.status&&!visits.isFetching?page.actions:[];
  const verifiedCustomer=customer.isSuccess&&customer.isFetchedAfterMount?customer.data:null;
  const property=verifiedCustomer?.properties.find(p=>p.id===job.propertyId);
  const schedule=(e:FormEvent)=>{e.preventDefault();setError(null);try{if(!busy&&!recoveryBlocked)perform({kind:"visit-create",jobId:job.id,body:visitInterval(start,end)});}catch(e){setError(e instanceof Error?e:new Error("Invalid schedule"));}};
  return <div className="space-y-5">
    <Card className="space-y-3 p-4 md:p-6">
      <h2 className="text-lg font-semibold break-words">{job.title}</h2><p className="capitalize">{job.status.replaceAll("_"," ")}</p>
      <p className="text-sm">{verifiedCustomer?.name??"Customer "+job.clientId}</p>{property&&<p className="text-sm">{property.address}</p>}<ErrorNotice error={customer.error}/>
      {verifiedCustomer&&!customer.isFetching&&<BusinessRecordLink kind="customer" id={job.clientId} companyId={job.companyId} disabled={busy||uncertain}/> }
      <p>{quoteMoney(job.totalCents,job.currency)}</p>
      {job.completedAt&&<p className="text-sm">Completed: {localTime(job.completedAt)}</p>}
      {visits.isSuccess && (job.status==="draft"||job.status==="scheduled") && rows.some(v=>["arrived","in_progress","completed"].includes(v.status)&&v.assignedUserId) && <p role="status" className="text-sm text-muted-foreground">Recorded visit activity exists. Advance the job through its available status actions to reconcile it without changing visit history.</p>}
      {confirm?<div className="space-y-2 rounded border p-3"><p>Confirm: {labels[confirm]} this job. The server validates all visits and required evidence.</p><div className="flex gap-2"><Button disabled={busy||uncertain||!actions.includes(confirm)} onClick={()=>{perform({kind:"job-status",jobId:job.id,body:{status:confirm}});setConfirm(null);}}>Confirm</Button><Button variant="outline" disabled={busy} onClick={()=>setConfirm(null)}>Back</Button></div></div>:<div className="flex flex-wrap gap-2">{actions.map(status=><Button key={status} variant="outline" disabled={busy||uncertain} onClick={()=>setConfirm(status)}>{labels[status]}</Button>)}</div>}
    </Card>
    <BookingToPaymentPanel key={job.companyId+":"+actorId+":"+job.id+":"+job.status+":"+job.completedAt} job={job} actorId={actorId} busy={busy||uncertain}/>
    {import.meta.env.VITE_JOB_INTAKE_ENABLED==="true"&&<JobIntakeWorkspace key={job.companyId+":"+actorId+":"+job.id} scope={{companyId:job.companyId,actorId,jobId:job.id}} disabled={busy||uncertain}/>}
    {import.meta.env.VITE_FIELD_CAPTURE_ENABLED==="true"&&<FieldCaptureWorkspace key={job.companyId+":"+actorId+":"+job.id} scope={{companyId:job.companyId,actorId,jobId:job.id}} disabled={busy||uncertain}/>}
    <JobCompletionReviewPanel key={job.companyId+":"+actorId+":"+job.id} companyId={job.companyId} jobId={job.id} actorId={actorId} busy={busy||uncertain}/>
    {import.meta.env.VITE_JOB_COST_ASSESSMENTS_ENABLED==="true"&&<JobFinancialPanel job={job} actorId={actorId} busy={busy||uncertain}/>}
    {import.meta.env.VITE_WORKFORCE_COMPETENCY_ENABLED==="true"&&<JobCompetencyPanel companyId={job.companyId} jobId={job.id} actorId={actorId} jobStatus={job.status} busy={busy||uncertain} onRequirementsChanged={()=>{void visits.refetch();}}/>}
    <Card className="space-y-4 p-4 md:p-6">
      <h2 className="text-lg font-semibold">Scheduled visits and evidence</h2>
      {visits.isLoading&&<p role="status">Loading visits…</p>}<ErrorNotice error={visits.error}/>{visits.isError&&<Button variant="outline" onClick={()=>void visits.refetch()}>Try again</Button>}
      {page&&!visits.isFetching&&<JobWorkloadSummary workload={page.workload}/>}
      {visits.isSuccess&&rows.length===0&&<p className="text-sm text-muted-foreground">No visits recorded.</p>}
      {rows.map(v=><VisitEditor key={v.id+":"+v.status+":"+v.assignedUserId} job={job} visit={v} actorId={actorId} busy={busy||uncertain||visits.isFetching||page?.jobStatus!==job.status} perform={perform}/>)}
      {page&&<div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">{page.total===0?"0 visits":rows.length===0?"No visits on this page":(offset+1)+"–"+(offset+rows.length)+" of "+page.total+" visits"}.</p>
        {offset>0&&<Button variant="outline" disabled={busy||visits.isFetching} onClick={()=>{setConfirm(null);setOffset(Math.max(0,offset-100));}}>Previous visits</Button>}
        {offset+rows.length<page.total&&offset<100000&&<Button variant="outline" disabled={busy||visits.isFetching} onClick={()=>{setConfirm(null);setOffset(offset+100);}}>More visits</Button>}
      </div>}
      {page&&page.jobStatus!==job.status&&<p role="status" className="text-sm">Job status changed. Refresh the workspace before making changes.</p>}
      {(!jobClosed(job.status)||uncertain)&&<form onSubmit={schedule} className="space-y-3 border-t pt-4">
        <h3 className="font-semibold">Add a visit</h3><p className="text-xs text-muted-foreground">Times use your device's local timezone. Check staff and calendar availability before adding a visit; this form does not reserve a booking slot.</p>
        <Label className="grid gap-2">Start<Input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)} required className="h-11"/></Label>
        <Label className="grid gap-2">End<Input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)} required className="h-11"/></Label>
        <ErrorNotice error={error}/>
        {uncertain?<div className="space-y-2"><p role="alert">A prior visit creation is unresolved. Re-enter the exact original start and end to retry the same request. Do not create a different visit; seek support if the original receipt cannot be verified.</p><Button type="submit" disabled={busy||recoveryBlocked||!page||page.jobStatus!==job.status||visits.isFetching}>Retry exact visit</Button></div>:<Button type="submit" disabled={busy||!page||page.jobStatus!==job.status||visits.isFetching}>Add visit</Button>}
      </form>}
    </Card>
  </div>;
}
function loadVisitRecovery(companyId:string,actorId:string){
  try{return {marker:readNativeVisitMarker(window.localStorage,{companyId,actorId}),error:null as string|null};}
  catch(e){return {marker:null,error:e instanceof Error?e.message:"Visit recovery unavailable."};}
}
function Workspace({companyId,actorId}:{companyId:string;actorId:string}){
  const client=useQueryClient();
  const key=["business-jobs",companyId,actorId] as const;
  const scope={companyId,actorId};
  const [scopeLost,setScopeLost]=useState(false);
  const writing=useRef(false);
  const [preparing,setPreparing]=useState(false);
  useEffect(()=>{
    const check=()=>{try{verifyScope({companyId,actorId});}catch{setScopeLost(true);}};
    check();window.addEventListener("storage",check);window.addEventListener("focus",check);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[companyId,actorId]);
  const [recovery,setRecovery]=useState(()=>loadVisitRecovery(companyId,actorId));
  const uncertain=!!recovery.marker||!!recovery.error;
  const [selected,setSelected]=useState<string|null>(()=>recovery.marker?.jobId??linkedRecord(window.location.search,companyId));
  useEffect(()=>{
    const checkRecovery=()=>{
      if(writing.current)return;
      const current=loadVisitRecovery(companyId,actorId);
      setRecovery(prior=>prior.error?prior:current);
      if(current.marker)setSelected(current.marker.jobId);
    };
    window.addEventListener("storage",checkRecovery);
    window.addEventListener("focus",checkRecovery);
    return()=>{window.removeEventListener("storage",checkRecovery);window.removeEventListener("focus",checkRecovery);};
  },[companyId,actorId]);
  const [filter,setFilter]=useState("all");
  const [reference,setReference]=useState(selected??"");
  const [referenceError,setReferenceError]=useState<Error|null>(null);
  const list=useQuery({queryKey:key,queryFn:async()=>scopedRows((await read<{data:Job[]}>(jobsPath,scope)).data,companyId),enabled:!scopeLost,retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const detail=useQuery({queryKey:[...key,"detail",selected],enabled:!scopeLost&&!!selected,retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,
    queryFn:async()=>verifiedJobDetail((await read<{data:unknown}>(jobDetailPath(selected!),scope)).data,companyId,selected!)});
  // Keep verified same-record detail mounted on background refresh so unsaved form inputs survive.
  // The render and mutation gates below still block writes until the refresh settles.
  const job=detail.isSuccess&&detail.isFetchedAfterMount?detail.data:undefined;
  const refresh=()=>Promise.all([client.invalidateQueries({queryKey:["business-jobs",companyId]}),client.invalidateQueries({queryKey:["business-visits",companyId]}),client.invalidateQueries({queryKey:["business-quotes",companyId]}),client.invalidateQueries({queryKey:["business-job-completion-review",companyId,actorId]}),client.invalidateQueries({queryKey:["business-job-financial",companyId,actorId]}),client.invalidateQueries({queryKey:["booking-to-payment",companyId,actorId]})]);
  const mutation=useMutation({mutationFn:async({op,marker}:{op:Operation;marker:NativeVisitMarker|null})=>{
    verifyScope(scope);
    const request=jobMutationRequest(op);
    if(op.kind==="visit-create"){
      if(!marker||!sameNativeVisitMarker(readNativeVisitMarker(window.localStorage,scope),marker))throw Error("Visit recovery changed before submission. Reconcile before continuing.");
    }
    const body=await(await apiRequest(request.method,request.path,request.body,{expectedCompanyId:companyId,expectedActorId:actorId,...(marker?{idempotencyKey:marker.key}:{})})).json() as {data:unknown};
    verifyScope(scope);
    verifyJobMutationReceipt(body.data,companyId,op);
    if(marker){await confirmNativeVisit(window.localStorage,scope,marker);setRecovery({marker:null,error:null});}
  },onSuccess:async()=>{try{await refresh();}catch{/* A verified receipt is not reversed by a refresh failure. */}},onError:async(_error,{marker})=>{
    if(marker){
      const latest=loadVisitRecovery(companyId,actorId);
      setRecovery(sameNativeVisitMarker(latest.marker,marker)?latest:{marker,error:"Visit recovery storage changed. Do not create another visit; seek support."});
    }
    try{await refresh();}catch{/* Keep recovery state even if the list cannot refresh. */}
  },onSettled:()=>{writing.current=false;},retry:false});
  const perform=(op:Operation)=>{
    if(writing.current||mutation.isPending||recovery.error||(uncertain&&op.kind!=="visit-create")||scopeLost||!job||job.id!==op.jobId||detail.isFetching||list.isFetching)return;
    writing.current=true;setPreparing(true);setReferenceError(null);
    void(async()=>{
      try{
        verifyScope(scope);
        let marker:NativeVisitMarker|null=null;
        const before=readNativeVisitMarker(window.localStorage,scope);
        if(op.kind==="visit-create"){
          if(recovery.marker&&!sameNativeVisitMarker(before,recovery.marker))throw Error("Stored visit recovery changed. Do not create another visit.");
          marker=await prepareNativeVisit(window.localStorage,scope,op.jobId,op.body,before);
          setRecovery({marker,error:null});setSelected(marker.jobId);
        }else if(before){setRecovery({marker:before,error:null});setSelected(before.jobId);throw Error("A prior visit is unresolved. Reconcile it before making another change.");}
        verifyScope(scope);
        mutation.mutate({op,marker});
      }catch(error){writing.current=false;setReferenceError(error instanceof Error?error:new Error("Visit recovery could not be prepared."));}
      finally{setPreparing(false);}
    })();
  };
  const rows=list.isSuccess&&list.isFetchedAfterMount?list.data.filter(j=>filter==="all"||j.status===filter):[];
  if(scopeLost)return <p role="alert">Your company or user session changed. Reload Jobs before continuing.</p>;
  try{verifyScope(scope);}catch{return <p role="alert">Your company or user session changed. Reload Jobs before continuing.</p>;}
  return <div className="space-y-5"><header><h1 className="text-2xl font-semibold">Jobs</h1><p className="text-muted-foreground">Manage approved quote jobs, field visits, staff and completion evidence.</p></header><ErrorNotice error={mutation.error}/>{recovery.error&&<p role="alert">{recovery.error}</p>}
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]">
      <Card className="space-y-3 p-4 md:p-6"><h2 className="text-lg font-semibold">Work orders</h2>
        <form className="space-y-2" onSubmit={e=>{e.preventDefault();if(writing.current||mutation.isPending||uncertain)return;setReferenceError(null);try{jobDetailPath(reference.trim());mutation.reset();setSelected(reference.trim().toLowerCase());}catch(err){setReferenceError(err instanceof Error?err:new Error("Invalid job reference"));}}}><Label className="grid gap-2">Exact job reference<Input value={reference} onChange={e=>setReference(e.target.value)} maxLength={36}/></Label><Button type="submit" variant="outline" disabled={preparing||mutation.isPending||uncertain}>Find job</Button></form><ErrorNotice error={referenceError}/>
        <Label className="grid gap-2">Status<select className="h-11 rounded border bg-background px-3" value={filter} onChange={e=>setFilter(e.target.value)}>{["all","draft","scheduled","in_progress","completed","cancelled"].map(s=><option key={s} value={s}>{s.replaceAll("_"," ")}</option>)}</select></Label>
        {list.isLoading&&<p role="status">Loading jobs…</p>}<ErrorNotice error={list.error}/>{list.isError&&<Button variant="outline" onClick={()=>void list.refetch()}>Try again</Button>}
        {list.isSuccess&&rows.length===0&&<p className="text-sm text-muted-foreground">No matching jobs. Convert an approved quote to create a work order.</p>}
        {rows.map(j=><button type="button" key={j.id} disabled={preparing||mutation.isPending||uncertain} aria-pressed={selected===j.id} onClick={()=>{mutation.reset();setSelected(j.id);}} className="block w-full rounded border p-3 text-left hover:bg-muted"><span className="block font-medium break-words">{j.title}</span><span className="text-sm">{j.status.replaceAll("_"," ")} · {quoteMoney(j.totalCents,j.currency)}</span></button>)}
        {list.isSuccess&&list.data.length===100&&<p className="text-xs text-muted-foreground">Showing the 100 most recently updated jobs.</p>}
      </Card>
      {job?<JobDetails key={job.id} job={job} actorId={actorId} busy={preparing||mutation.isPending||list.isFetching||detail.isFetching} uncertain={uncertain} recoveryBlocked={!!recovery.error} perform={perform}/>:<Card className="space-y-2 p-6"><ErrorNotice error={detail.error}/>{detail.isError&&<Button variant="outline" onClick={()=>void detail.refetch()}>Try again</Button>}{selected&&detail.isFetching?<p role="status">Checking job…</p>:!selected?<p>Select a job or find an exact reference to manage visits and completion.</p>:null}</Card>}
    </div></div>;
}
export default function BusinessJobsPage(){
  const companies=useQuery({queryKey:["/api/auth/companies"],queryFn:()=>read<CompanyList>("/api/auth/companies"),retry:false,refetchOnMount:"always"});
  if(companies.isPending)return <p role="status">Checking company…</p>;
  if(companies.isError)return <div className="space-y-3"><ErrorNotice error={companies.error}/><Button onClick={()=>void companies.refetch()}>Try again</Button></div>;
  const active=companies.data?.companies.find(c=>c.id===companies.data?.activeCompanyId);
  if(!active||!canRemoveCustomer(active.role))return <p role="alert">A company owner or administrator is required to manage jobs.</p>;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch(e){return <ErrorNotice error={e}/>;}
  return <Workspace key={active.id+":"+actorId} companyId={active.id} actorId={actorId}/>;
}
