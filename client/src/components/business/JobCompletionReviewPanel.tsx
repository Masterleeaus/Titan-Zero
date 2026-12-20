import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const schema=z.object({
  companyId:z.string().uuid(),jobId:z.string().uuid(),actorUserId:z.string(),taskId:z.literal("job-completion"),manualOnly:z.boolean(),
  state:z.enum(["not_configured","draft","active","paused","cancelled"]),revision:z.number().int().positive().nullable(),
  version:z.string().nullable(),jobStatus:z.string(),planKey:z.string().regex(/^[0-9a-f]{64}$/),
  readiness:z.object({state:z.enum(["ready","blocked","already_completed"]),blocker:z.string().nullable(),
    progress:z.object({totalVisits:z.number().int().nonnegative(),completedVisits:z.number().int().nonnegative(),cancelledVisits:z.number().int().nonnegative(),
      outstandingVisits:z.number().int().nonnegative(),missingEvidenceVisits:z.number().int().nonnegative(),requiredCriteria:z.number().int().nonnegative(),
      remainingRequiredCriteria:z.number().int().nonnegative()}).refine(p=>p.totalVisits===p.completedVisits+p.cancelledVisits+p.outstandingVisits&&
      p.missingEvidenceVisits<=p.completedVisits&&p.remainingRequiredCriteria<=p.requiredCriteria).nullable().optional()}),
  summaryState:z.enum(["not_completed","unverified","verified"]),
  summary:z.object({status:z.literal("draft"),subject:z.string(),body:z.string()}).nullable(),
  invoice:z.object({status:z.enum(["existing","blocked","approval_required"]),reason:z.string().optional()}),
  notices:z.array(z.object({visitId:z.string().uuid(),evidencePresent:z.boolean(),staffTaskId:z.string().uuid().nullable()})).max(100),
  missingInvoice:z.object({staffTaskId:z.string().uuid().nullable()}).nullable(),graceMinutes:z.number().int().positive(),
  runPhase:z.string().nullable(),
  run:z.object({key:z.string(),outcome:z.string(),phase:z.string().nullable(),aiCalls:z.literal(0)}).optional()
});
type Review=z.infer<typeof schema>;
const labels:Record<string,string>={job_not_in_progress:"Start the parent job first.",visits_outstanding:"Finish all visits and complete at least one.",completion_evidence_missing:"Record completion evidence.",required_criteria_outstanding:"Finish required completion criteria."};
export default function JobCompletionReviewPanel({companyId,jobId,actorId,busy}:{companyId:string;jobId:string;actorId:string;busy:boolean}){
  const path="/api/desk/business/jobs/"+jobId+"/completion-review";
  const scope={expectedCompanyId:companyId,expectedActorId:actorId};
  const client=useQueryClient();
  const [lost,setLost]=useState(false);
  const [confirmation,setConfirmation]=useState<{action:"run"|"pause";revision:number|null;planKey:string}|null>(null);
  function verify(){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}
  function checked(raw:unknown):Review{
    verify();
    const data=schema.parse(raw);
    if(data.companyId!==companyId||data.jobId!==jobId||data.actorUserId!==actorId)throw Error("Completion review scope changed.");
    return data;
  }
  const query=useQuery({queryKey:["business-job-completion-review",companyId,actorId,jobId],enabled:!lost,queryFn:async()=>{verify();return checked((await (await apiRequest("GET",path,undefined,scope)).json()).data);},retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
  const change=useMutation({mutationFn:async(input:{action:"run"|"pause";expectedRevision:number|null;planKey:string;confirmed:true})=>{verify();return checked((await (await apiRequest("POST",path,input,scope)).json()).data);},retry:false,onSettled:async()=>{
    await Promise.all([
      client.invalidateQueries({queryKey:["business-job-completion-review",companyId,actorId]}),
      client.invalidateQueries({queryKey:["job-completion-settings",companyId,actorId]}),
    ]);
  }});
  useEffect(()=>{
    const check=()=>{try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}catch{setLost(true);setConfirmation(null);}};
    check();window.addEventListener("storage",check);window.addEventListener("focus",check);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[companyId,actorId]);
  const data=!lost&&query.isSuccess&&query.isFetchedAfterMount?query.data:null;
  const locked=busy||query.isFetching||change.isPending||lost;
  useEffect(()=>{
    if(confirmation&&(!data||confirmation.revision!==data.revision||confirmation.planKey!==data.planKey))setConfirmation(null);
  },[confirmation,data]);
  if(lost)return <p role="alert">Your company or user session changed. Reload Jobs.</p>;
  try{verify();}catch{return <p role="alert">Your company or user session changed. Reload Jobs.</p>;}
  const invoke=(action:"run"|"pause")=>{
    if(!data||locked)return;
    setConfirmation({action,revision:data.revision,planKey:data.planKey});
  };
  return <Card className="space-y-3 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Job Completion · Smart Task</h2>
    <p className="text-xs text-muted-foreground">Uses recorded business evidence, no AI tokens, no automatic invoice or customer send.</p>
    {query.isFetching&&<p role="status">Checking recorded evidence…</p>}
    {(query.isError||change.isError)&&<p role="alert" className="text-sm text-destructive">Review unavailable or changed. Reload recorded results before retrying.</p>}
    <Button variant="outline" disabled={locked} onClick={()=>{void query.refetch().then(result=>{if(result.isSuccess)change.reset();});}}>Refresh review</Button>
    {data&&<>
      <p className="text-sm">Company task: {data.state.replaceAll("_"," ")} · {data.manualOnly?"Manual mode":"Automatic mode selected (check Settings for availability)"}</p>
      {!data.manualOnly&&data.state!=="active"&&<p className="text-sm">Automatic review is not active. <a className="underline" href="/app/settings?tab=smart-tasks">Review or enable the mode in Settings.</a></p>}
      <p className="text-sm">Completion readiness: {data.readiness.state==="blocked"?(labels[data.readiness.blocker??""]??"Review outstanding evidence."):data.readiness.state==="ready"?"Ready for the existing job completion action.":"Already completed."}</p>
      {data.readiness.progress ? <div className="rounded border p-3 text-sm space-y-1">
        <h3 className="font-medium">Completion evidence progress</h3>
        <p>Visits: {data.readiness.progress.completedVisits} completed, {data.readiness.progress.outstandingVisits} outstanding, {data.readiness.progress.cancelledVisits} cancelled.</p>
        <p>Completed visits missing notes or signoff: {data.readiness.progress.missingEvidenceVisits}.</p>
        <p>Required checklist items: {data.readiness.progress.requiredCriteria-data.readiness.progress.remainingRequiredCriteria} of {data.readiness.progress.requiredCriteria} recorded complete; {data.readiness.progress.remainingRequiredCriteria} outstanding.</p>
        {data.readiness.progress.requiredCriteria===0&&<p className="text-xs text-muted-foreground">No required criteria recorded; this is not a quality certification.</p>}
        <p className="text-xs text-muted-foreground">Recorded evidence only. The existing completion action still checks authority and the full snapshot.</p>
      </div> : <p className="text-sm text-muted-foreground">Detailed completion evidence progress unavailable.</p>}
      <p className="text-sm">Invoice: {data.invoice.status==="existing"?"Already recorded":data.invoice.status==="approval_required"?"Eligible for invoice preparation; use the approved invoice workflow.":"Not eligible or requires reconciliation."}</p>
      {data.summary&&<div className="rounded border p-3 text-sm"><h3 className="font-medium">{data.summary.subject} (draft)</h3><p className="whitespace-pre-wrap">{data.summary.body}</p><p className="text-xs text-muted-foreground">Not sent.</p></div>}
      {!data.summary&&<p className="text-sm">Customer summary: {data.summaryState==="unverified"?"Evidence could not be verified.":"Available after verified job completion."}</p>}
      <p className="text-sm">Completed visits: {data.notices.length}; internal review tasks recorded: {data.notices.filter(n=>n.staffTaskId).length}. Evidence missing: {data.notices.filter(n=>!n.evidencePresent).length}.</p>
      <p className="text-sm">Missing invoice review ({data.graceMinutes} min grace): {data.missingInvoice?(data.missingInvoice.staffTaskId?"Task recorded":"Eligible for internal review task"):"Not currently due."}</p>
      {data.runPhase&&<p role="status" className="text-sm">Recorded run: {data.runPhase.replaceAll("_"," ")}. {data.runPhase!=="completed"&&"No automatic replay; inspect recorded tasks before further action."}</p>}
      {change.data?.run&&<p role="status" className="text-sm">Last request: {change.data.run.outcome}, checkpoint {change.data.run.phase??"unavailable"}; AI calls: 0.</p>}
      {confirmation&&<div className="space-y-2 rounded border p-3">
        <p>{confirmation.action==="pause"?"Pause the company-wide completion review?":"Record eligible internal staff tasks? No invoice or customer message will be sent."}</p>
        <div className="flex flex-wrap gap-2"><Button disabled={locked||change.isError||confirmation.revision!==data.revision||confirmation.planKey!==data.planKey} onClick={()=>{change.mutate({action:confirmation.action,expectedRevision:confirmation.revision,planKey:confirmation.planKey,confirmed:true});setConfirmation(null);}}>Confirm</Button>
        <Button variant="outline" onClick={()=>setConfirmation(null)}>Cancel</Button></div>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={locked||!!confirmation||change.isError||data.state==="cancelled"||(!data.manualOnly&&data.state!=="active")||!!data.runPhase} onClick={()=>invoke("run")}>{data.state==="active"?"Run review":data.state==="paused"?"Resume manual review and run":"Activate manual review and run"}</Button>
        {data.state==="active"&&<Button variant="outline" disabled={locked||!!confirmation} onClick={()=>invoke("pause")}>Pause review</Button>}
      </div>
    </>}
  </Card>;
}
