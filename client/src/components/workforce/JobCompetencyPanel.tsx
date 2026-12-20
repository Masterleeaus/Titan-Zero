import {useRef,useState,type FormEvent} from "react";
import {useQuery,useMutation,useQueryClient} from "@tanstack/react-query";
import {apiRequest} from "@/lib/queryClient";
import {eligibleStaff,staffSearchPath} from "@/lib/business-job-form";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";

const prefix="/api/desk/business/competency";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const skillPattern=/^[a-z][a-z0-9_-]{0,63}$/;
type Requirement={skillCode:string;required:boolean;version:number};
type Credential={id:string;companyId:string;staffUserId:string;skillCode:string;evidenceRef:string;verifiedBy:string;verifiedAt:string;expiresAt:string;revokedAt:string|null;revokedBy:string|null;state:"verified"|"expired"|"revoked"};
type Issue={id:string;skillCode:string;evidenceRef:string;expiresAt:string;attested:true};
type Props={companyId:string;actorId:string;jobId:string;jobStatus:string;busy:boolean;onRequirementsChanged:()=>void};
function object(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Competency response could not be verified.");
 return value as Record<string,unknown>;
}
function requirement(value:unknown):Requirement{
 const r=object(value);
 if(typeof r.skillCode!=="string"||!skillPattern.test(r.skillCode)||typeof r.required!=="boolean"||typeof r.version!=="number"||!Number.isSafeInteger(r.version)||r.version<1)throw Error("Invalid requirement receipt.");
 return {skillCode:r.skillCode,required:r.required,version:r.version};
}
function credential(value:unknown,co:string,staff:string):Credential{
 const r=object(value),date=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v));
 if(typeof r.id!=="string"||!uuid.test(r.id)||r.companyId!==co||r.staffUserId!==staff||typeof r.skillCode!=="string"||!skillPattern.test(r.skillCode)||
  typeof r.evidenceRef!=="string"||!r.evidenceRef||r.evidenceRef.length>200||typeof r.verifiedBy!=="string"||!r.verifiedBy||!date(r.verifiedAt)||!date(r.expiresAt)||
  !(r.revokedAt===null||date(r.revokedAt))||!(r.revokedBy===null||typeof r.revokedBy==="string")||
  (r.state!=="verified"&&r.state!=="expired"&&r.state!=="revoked")||(r.state==="revoked")!==(r.revokedAt!==null))throw Error("Invalid credential receipt.");
 return r as Credential;
}
const message=(error:unknown)=>error instanceof Error?error.message:"Competency operation failed.";
export default function JobCompetencyPanel({companyId,actorId,jobId,jobStatus,busy,onRequirementsChanged}:Props){
 const client=useQueryClient();
 const [skill,setSkill]=useState("");
 const [staffSearch,setStaffSearch]=useState("");
 const [staffId,setStaffId]=useState("");
 const [offset,setOffset]=useState(0);
 const [evidence,setEvidence]=useState("");
 const [expiry,setExpiry]=useState("");
 const [attested,setAttested]=useState(false);
 const [pendingIssue,setPendingIssue]=useState<{staff:string;body:Issue}|null>(null);
 const [revokeArmed,setRevokeArmed]=useState<string|null>(null);
 const [discardArmed,setDiscardArmed]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const issueRef=useRef<{staff:string;body:Issue}|null>(null);
 const request=async(method:string,path:string,body?:unknown)=>{
  const r=await apiRequest(method,path,body,{expectedCompanyId:companyId,expectedActorId:actorId});
  return object(await r.json()).data;
 };
 const jobKey=["workforce-competency-job",companyId,actorId,jobId];
 const staffKey=["workforce-competency-staff",companyId,actorId,staffId,offset];
 const reqs=useQuery({queryKey:jobKey,queryFn:async()=>{
  const r=object(await request("GET",prefix+"/jobs/"+jobId));
  if(r.companyId!==companyId||r.jobId!==jobId||typeof r.jobStatus!=="string"||!Array.isArray(r.rows)||r.rows.length>64)throw Error("Invalid job requirements.");
  const rows=r.rows.map(requirement);if(new Set(rows.map(row=>row.skillCode)).size!==rows.length)throw Error("Duplicate requirement.");
  return {status:r.jobStatus,rows};
 },staleTime:0,retry:false,refetchOnMount:"always"});
 const staff=useQuery({queryKey:["workforce-competency-directory",companyId,actorId,staffSearch.trim()],queryFn:async()=>{
  const r=await request("GET",staffSearchPath(staffSearch,0));
  return eligibleStaff(r,companyId);
 },staleTime:0,retry:false});
 const selected=staff.data?.find(s=>s.id===staffId);
 const previewKey=["workforce-competency-preview",companyId,actorId,jobId,staffId];
 const preview=useQuery({queryKey:previewKey,enabled:!!selected,staleTime:0,retry:false,refetchOnMount:"always",queryFn:async()=>{
  const r=object(await request("GET",prefix+"/jobs/"+jobId+"/staff/"+staffId+"/preview"));
  if(r.companyId!==companyId||r.jobId!==jobId||r.staffUserId!==staffId||typeof r.staffActive!=="boolean"||
    r.advisoryOnly!==true||r.assignmentAuthorized!==false||typeof r.assessedAt!=="string"||typeof r.requiredThrough!=="string"||
    !Number.isFinite(Date.parse(r.assessedAt))||!Number.isFinite(Date.parse(r.requiredThrough))||Date.parse(r.requiredThrough)<Date.parse(r.assessedAt)||
    !Array.isArray(r.required)||r.required.length>64||!Array.isArray(r.missing)||typeof r.competencySatisfied!=="boolean")throw Error("Invalid competency preview.");
  const required=r.required.map(value=>{
   const row=object(value);
   if(typeof row.skillCode!=="string"||!skillPattern.test(row.skillCode)||typeof row.matched!=="boolean"||(!r.staffActive&&row.matched))throw Error("Invalid competency preview skill.");
   return {skillCode:row.skillCode,matched:row.matched};
  });
  const missing=required.filter(row=>!row.matched).map(row=>row.skillCode);
  const reportedMissing=r.missing;
  if(new Set(required.map(row=>row.skillCode)).size!==required.length||reportedMissing.length!==missing.length||missing.some((v,i)=>v!==reportedMissing[i])||
    r.competencySatisfied!==(r.staffActive&&missing.length===0))throw Error("Inconsistent competency preview.");
  return {required,missing,staffActive:r.staffActive,competencySatisfied:r.competencySatisfied,assessedAt:r.assessedAt,requiredThrough:r.requiredThrough};
 }});
 const credentials=useQuery({queryKey:staffKey,enabled:!!selected,queryFn:async()=>{
  const r=object(await request("GET",prefix+"/staff/"+staffId+"?offset="+offset));
  if(r.companyId!==companyId||r.staffUserId!==staffId||r.offset!==offset||!Array.isArray(r.rows)||r.rows.length>100)throw Error("Invalid credential list.");
  return r.rows.map(v=>credential(v,companyId,staffId));
 },staleTime:0,retry:false});
 const mutate=useMutation({mutationFn:async(op:
  {kind:"requirement";body:{skillCode:string;required:boolean;expectedVersion:number}}|
  {kind:"issue";staff:string;body:Issue}|
  {kind:"revoke";staff:string;id:string})=>{
   if(op.kind==="requirement"){
    const r=object(await request("PUT",prefix+"/jobs/"+jobId,op.body));
    const row=requirement(r);
    if(r.companyId!==companyId||r.jobId!==jobId||row.skillCode!==op.body.skillCode||row.required!==op.body.required||row.version!==op.body.expectedVersion+1)throw Error("Requirement save not confirmed. Refresh before retrying.");
   }else if(op.kind==="issue"){
    const row=credential(await request("POST",prefix+"/staff/"+op.staff,op.body),companyId,op.staff);
    if(row.id!==op.body.id||row.skillCode!==op.body.skillCode||row.evidenceRef!==op.body.evidenceRef||row.verifiedBy!==actorId||Date.parse(row.expiresAt)!==Date.parse(op.body.expiresAt))throw Error("Credential save not confirmed. Retry the same request.");
   }else{
    const row=credential(await request("POST",prefix+"/staff/"+op.staff+"/"+op.id+"/revoke",{}),companyId,op.staff);
    if(row.id!==op.id||row.state!=="revoked")throw Error("Revocation not confirmed. Refresh before retrying.");
   }
   return op.kind;
 },retry:false,onSuccess:async kind=>{
  setError(null);if(kind==="issue"){issueRef.current=null;setPendingIssue(null);setDiscardArmed(false);setEvidence("");setExpiry("");setAttested(false);}
  if(kind==="revoke")setRevokeArmed(null);
  await Promise.all([client.invalidateQueries({queryKey:jobKey}),client.invalidateQueries({queryKey:["workforce-competency-staff",companyId,actorId]}),client.invalidateQueries({queryKey:["workforce-competency-preview",companyId,actorId,jobId]})]);
  onRequirementsChanged();
 },onError:e=>setError(message(e))});
 const locked=busy||mutate.isPending;
 const canConfigure=!locked&&jobStatus==="draft"&&reqs.data?.status==="draft"&&!reqs.isFetching;
 function saveRequirement(e:FormEvent){
  e.preventDefault();setError(null);
  if(!canConfigure)return;
  const code=skill.trim();
  if(!skillPattern.test(code)){setError("Use a lowercase skill code, e.g. electrical-safety.");return;}
  const old=reqs.data?.rows.find(r=>r.skillCode===code);
  if(old?.required){setError("This skill is already required.");return;}
  mutate.mutate({kind:"requirement",body:{skillCode:code,required:true,expectedVersion:old?.version??0}});
 }
 function saveCredential(e:FormEvent){
  e.preventDefault();setError(null);if(locked)return;
  if(issueRef.current){mutate.mutate({kind:"issue",...issueRef.current});return;}
  const code=skill.trim(),ref=evidence.trim(),at=new Date(expiry);
  if(!selected||staffId===actorId||!attested||!skillPattern.test(code)||!ref||ref.length>200||!Number.isFinite(at.getTime())||at.getTime()<=Date.now()){
   setError("Choose another staff member, provide a skill code and reviewed evidence reference, and confirm future expiry.");return;
  }
  const body:Issue={id:crypto.randomUUID(),skillCode:code,evidenceRef:ref,expiresAt:at.toISOString(),attested:true};
  issueRef.current={staff:staffId,body};setPendingIssue(issueRef.current);mutate.mutate({kind:"issue",...issueRef.current});
 }
 return <Card className="space-y-4 p-4 md:p-6">
  <h2 className="text-lg font-semibold">Workforce competency and job eligibility</h2>
  <p className="text-sm text-muted-foreground">Only independently reviewed evidence qualifies. Course completion alone is not a credential. Requirements are checked for each assignment and again when recording arrival or starting work.</p>
  <Label className="grid gap-2">Skill code<Input value={skill} onChange={e=>{setSkill(e.target.value);setAttested(false);}} placeholder="e.g. equipment-safety" maxLength={64} disabled={locked||!!pendingIssue}/></Label>
  <form className="space-y-2" onSubmit={saveRequirement}>
   <h3 className="font-semibold">Job requirements</h3>
   {reqs.data?.rows.map(row=><div key={row.skillCode} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2"><span>{row.skillCode} · {row.required?"Required":"Not required"}</span>{row.required&&<Button type="button" variant="outline" disabled={!canConfigure} onClick={()=>mutate.mutate({kind:"requirement",body:{skillCode:row.skillCode,required:false,expectedVersion:row.version}})}>Remove requirement</Button>}</div>)}
   <Button disabled={!canConfigure||!!pendingIssue} type="submit">Require skill for this job</Button>
   <p className="text-xs text-muted-foreground">Configure before the job is scheduled or staff assigned. Existing requirements remain enforced if the optional editor is disabled.</p>
  </form>
  <form className="space-y-3 border-t pt-4" onSubmit={saveCredential}>
   <h3 className="font-semibold">Review staff credentials</h3>
   <Label className="grid gap-2">Find staff<Input value={staffSearch} maxLength={100} disabled={locked||!!pendingIssue} onChange={e=>{setStaffSearch(e.target.value);setStaffId("");setOffset(0);setRevokeArmed(null);setAttested(false);}}/></Label>
   <Label className="grid gap-2">Staff<select className="rounded border bg-background p-2" value={selected?.id??""} disabled={locked||!!pendingIssue||staff.isFetching} onChange={e=>{setStaffId(e.target.value);setOffset(0);setRevokeArmed(null);setAttested(false);}}><option value="">Select active staff</option>{staff.data?.map(row=><option key={row.id} value={row.id}>{row.name||row.id}</option>)}</select></Label>
   {selected&&<div className="space-y-2 rounded border p-3" aria-label="Job competency preview">
    <h4 className="font-semibold">Required skill coverage</h4>
    {preview.isFetching?<p role="status" className="text-sm">Checking recorded evidence…</p>:preview.isSuccess&&<div className="space-y-2">
     <p className="text-sm">{!preview.data.staffActive?"Staff membership is not active.":preview.data.competencySatisfied?"Recorded competency requirements are covered.":"Required competency evidence is missing or expires too early."}</p>
     {preview.data.required.map(row=><p className="text-sm" key={row.skillCode}>{row.skillCode} · {row.matched?"Covered":"Not covered"}</p>)}
     <p className="text-xs text-muted-foreground">Assessed {new Date(preview.data.assessedAt).toLocaleString()}; evidence must remain valid beyond {new Date(preview.data.requiredThrough).toLocaleString()} (latest outstanding visit end or assessment time). This is not dispatch approval; assignment and work start recheck evidence.</p>
    </div>}
   </div>}
   {credentials.data?.map(row=><div className="space-y-2 rounded border p-3" key={row.id}><p>{row.skillCode} · {row.state}</p><p className="text-xs break-all">Evidence reference: {row.evidenceRef}</p><p className="text-sm">Expires {new Date(row.expiresAt).toLocaleString()}</p>
    {row.state!=="revoked"&&(revokeArmed===row.id?<div className="flex gap-2"><Button type="button" variant="destructive" disabled={locked||!!pendingIssue} onClick={()=>mutate.mutate({kind:"revoke",staff:staffId,id:row.id})}>Confirm revocation</Button><Button type="button" variant="outline" onClick={()=>setRevokeArmed(null)}>Cancel</Button></div>:<Button type="button" variant="outline" disabled={locked||!!pendingIssue} onClick={()=>setRevokeArmed(row.id)}>Revoke credential</Button>)}
   </div>)}
   {offset>0&&<Button type="button" variant="outline" disabled={locked||!!pendingIssue} onClick={()=>setOffset(n=>n-100)}>Previous credentials</Button>}
   {credentials.data?.length===100&&offset<100000&&<Button type="button" variant="outline" disabled={locked||!!pendingIssue} onClick={()=>setOffset(n=>n+100)}>More credentials</Button>}
   <Label className="grid gap-2">Reviewed evidence reference<Input value={evidence} maxLength={200} disabled={locked||!!pendingIssue} onChange={e=>{setEvidence(e.target.value);setAttested(false);}} placeholder="Internal document or assessor reference; no personal documents"/></Label>
   <Label className="grid gap-2">Expiry (local time)<Input type="datetime-local" value={expiry} disabled={locked||!!pendingIssue} onChange={e=>{setExpiry(e.target.value);setAttested(false);}}/></Label>
   <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={attested} disabled={locked||!!pendingIssue} onChange={e=>setAttested(e.target.checked)}/>I independently reviewed the evidence and confirm this staff member meets the stated competency until expiry.</label>
   <Button type="submit" disabled={locked||(!pendingIssue&&(!selected||staffId===actorId||!attested))}>{pendingIssue?"Retry same credential request":"Record verified credential"}</Button>
   {pendingIssue&&<div className="space-y-2 rounded border p-3"><p role="status" className="text-sm">Retry the same request to confirm its outcome. If the request failed validation, refresh the records before discarding the local attempt. Discarding does not revoke or delete any saved credential.</p>{discardArmed?<div className="flex flex-wrap gap-2"><Button type="button" variant="destructive" disabled={locked} onClick={()=>{issueRef.current=null;setPendingIssue(null);setDiscardArmed(false);setAttested(false);setError(null);void credentials.refetch();}}>Confirm discard local attempt</Button><Button type="button" variant="outline" disabled={locked} onClick={()=>setDiscardArmed(false)}>Keep attempt</Button></div>:<Button type="button" variant="outline" disabled={locked} onClick={()=>{void credentials.refetch();setDiscardArmed(true);}}>Review records and discard attempt</Button>}</div>}
  </form>
  {[error,reqs.error,staff.error,credentials.error,preview.error].filter(Boolean).map((e,i)=><p role="alert" className="text-sm text-destructive" key={i}>{typeof e==="string"?e:message(e)}</p>)}
  <Button type="button" variant="outline" disabled={locked} onClick={()=>{void reqs.refetch();void staff.refetch();if(selected){void credentials.refetch();void preview.refetch();}}}>Refresh competency records</Button>
 </Card>;
}
