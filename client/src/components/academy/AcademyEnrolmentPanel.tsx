import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { withAuthDeadline } from "@/lib/auth-transport";
import { workspaceIdentity } from "@/lib/workspace-company-request";
import { eligibleStaff, staffSearchPath, type Staff } from "@/lib/business-job-form";
import { academyManager, academyEnrollmentGuard, enrollmentSelection, submitEnrollment, type EnrollmentOutcome } from "@/lib/academy-enrolment";
import type { LearnerScope } from "@/lib/academy-scope";

type Course = {courseId:string;title:string};
type Lookup = {courseId:string;search:string;offset:number;generation:number};
type Notice = {courseId:string;kind:"active"|"refused";text:string};

export default function AcademyEnrolmentPanel({scope,course,currentHeader,onEnrolled}:{scope:LearnerScope;course:Course|null;currentHeader:()=>string|null;onEnrolled:(learnerId:string)=>void}){
  const [draft,setDraft]=useState("");
  const [lookup,setLookup]=useState<Lookup|null>(null);
  const [selection,setSelection]=useState("");
  const [notice,setNotice]=useState<Notice|null>(null);
  const phase=useSyncExternalStore(academyEnrollmentGuard.subscribe,()=>academyEnrollmentGuard.status(scope));
  const serial=useRef(0),alive=useRef(true);
  const verifiedStaff=useRef<{header:string;generation:number}|null>(null);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const manager=academyManager(scope.role),current=!!course&&lookup?.courseId===course.courseId;
  const busy=phase==="pending";
  function pinned(){
    const header=currentHeader(),identity=workspaceIdentity(header);
    if(!header||!identity||!manager||identity.companyId!==scope.companyId||identity.actorId!==scope.actorId)throw Error("Academy workspace changed");
    return header;
  }
  const staff=useQuery<Staff[]>({
    queryKey:["academy-staff",scope.companyId,scope.actorId,lookup?.courseId??null,lookup?.search??"",lookup?.offset??0,lookup?.generation??0],
    enabled:manager&&current&&phase!=="unknown",staleTime:0,gcTime:0,retry:false,
    refetchOnMount:"always",refetchOnWindowFocus:"always",refetchOnReconnect:"always",
    queryFn:async({signal})=>{
      verifiedStaff.current=null;
      if(!lookup||!current)throw Error("Staff selection unavailable");
      const captured=pinned(),generation=lookup.generation;
      const body:unknown=await withAuthDeadline(async requestSignal=>{
        const response=await fetch(staffSearchPath(lookup.search,lookup.offset),{headers:{Authorization:captured},credentials:"omit",cache:"no-store",redirect:"error",signal:requestSignal});
        if(!response.ok)throw Error("Staff selection unavailable");
        return response.json();
      },undefined,signal);
      if(currentHeader()!==captured||signal.aborted)throw Error("Academy workspace changed");
      if(!body||typeof body!=="object"||Array.isArray(body))throw Error("Staff selection unavailable");
      const rows=(body as {data?:unknown}).data;
      if(!Array.isArray(rows)||rows.length>100)throw Error("Staff selection unavailable");
      const verified=eligibleStaff(rows,scope.companyId);
      verifiedStaff.current={header:captured,generation};
      return verified;
    },
  });
  const fresh=!!current&&staff.isSuccess&&staff.isFetchedAfterMount&&!staff.isFetching&&!staff.isError&&
    verifiedStaff.current?.header===currentHeader()&&verifiedStaff.current?.generation===lookup?.generation;
  const rows:Staff[]=fresh?(staff.data??[]):[];
  function find(offset=0,search=draft.trim()){
    if(!course||!manager||academyEnrollmentGuard.status(scope)!=="idle")return;
    setSelection("");setLookup({courseId:course.courseId,search,offset,generation:++serial.current});setNotice(null);
  }
  async function enroll(){
    if(!course||!manager||!fresh||!selection||academyEnrollmentGuard.status(scope)!=="idle")return;
    let captured:string,payload:{learnerId:string};
    const chosenCourse=course.courseId,chosenName=course.title;
    try{captured=pinned();payload=enrollmentSelection(rows,selection,chosenCourse,scope,true);if(verifiedStaff.current?.header!==captured)throw Error("Staff selection changed");}
    catch{setNotice({courseId:chosenCourse,kind:"refused",text:"Select current eligible staff and course again."});return;}
    if(!academyEnrollmentGuard.begin(scope))return;
    setNotice(null);
    let outcome:EnrollmentOutcome="unknown";
    try{
      const result=await withAuthDeadline(signal=>submitEnrollment({courseId:chosenCourse,learnerId:payload.learnerId,captured,currentHeader,signal,request:(url,options)=>fetch(url,options)}));
      if(currentHeader()===captured)outcome=result;
      if(outcome==="active"&&alive.current)onEnrolled(payload.learnerId);
    }catch{/* Interrupted or malformed reply does not prove there was no enrolment. */}
    finally{
      academyEnrollmentGuard.finish(scope,outcome);
      if(alive.current){
        setSelection("");
        if(outcome==="active")setNotice({courseId:chosenCourse,kind:"active",text:`Enrolment is active for ${chosenName}. This does not complete lessons or certify competency.`});
        else if(outcome==="refused")setNotice({courseId:chosenCourse,kind:"refused",text:"Enrolment was not accepted. Check current staff membership and course access."});
        else {setLookup(null);verifiedStaff.current=null;}
      }
    }
  }
  if(!manager||!course)return null;
  return <section className="space-y-3 rounded-xl border border-white/10 p-4" aria-label="Assign Academy course">
    <h3 className="font-semibold">Assign course to staff</h3>
    <p className="text-sm text-slate-400">Selected course: {course.title}. Only a current company manager can assign active staff.</p>
    {notice?.courseId===course.courseId&&<p role={notice.kind==="active"?"status":"alert"}>{notice.text}</p>}
    {phase==="unknown"?<>
      <p role="alert">Enrolment could not be confirmed. No automatic retry. Check with the learner before starting a fresh selection.</p>
      <button type="button" className="underline" onClick={()=>{if(academyEnrollmentGuard.acknowledge(scope)){setNotice(null);setLookup(null);setSelection("");}}}>I checked with the learner; start a fresh selection</button>
    </>:<>
      <label className="grid gap-1">Find eligible staff<input maxLength={100} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy} className="rounded border bg-background p-2"/></label>
      <button type="button" className="rounded border px-3 py-2" onClick={()=>find()} disabled={busy}>Search staff</button>
      {current&&<>
        <p role="status">{staff.isFetching?"Checking current staff…":staff.isError?"Staff unavailable; search again.":fresh&&rows.length===0?"No active staff found.":""}</p>
        <label className="grid gap-1">Staff member<select value={rows.some(s=>s.id===selection)?selection:""} onChange={e=>setSelection(e.target.value)} disabled={busy||!fresh} className="rounded border bg-background p-2">
          <option value="">Choose eligible staff</option>{rows.map(s=><option value={s.id} key={s.id}>{s.name||"Staff "+s.id.slice(0,8)} · {s.role}</option>)}
        </select></label>
        <div className="flex gap-2">
          <button type="button" disabled={busy||!fresh||!lookup||lookup.offset===0} onClick={()=>find(Math.max(0,(lookup?.offset??0)-100),lookup?.search)}>Previous</button>
          <button type="button" disabled={busy||!fresh||rows.length!==100||!lookup||lookup.offset>=100000} onClick={()=>find((lookup?.offset??0)+100,lookup?.search)}>Next</button>
        </div>
        <button type="button" className="rounded border px-3 py-2" onClick={()=>void enroll()} disabled={busy||!fresh||!rows.some(s=>s.id===selection)}>{busy?"Assigning…":"Assign selected course"}</button>
      </>}
    </>}
  </section>;
}
