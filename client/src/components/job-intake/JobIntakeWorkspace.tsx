import {useState} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {getIntake,checkSession} from "@/lib/job-intake-api";
import type {Scope,Template} from "@/lib/job-intake-contract";
import {IntakeStatus} from "./IntakeStatus";
import {TemplateLibrary} from "./TemplateLibrary";
import {AssessmentEditor} from "./AssessmentEditor";
import {AssessmentHistory} from "./AssessmentHistory";
function Intake({scope,disabled}:{scope:Scope;disabled:boolean}){
 const cache=useQueryClient(),key=["job-intake",scope.companyId,scope.actorId,scope.jobId],q=useQuery({queryKey:key,queryFn:()=>getIntake(scope),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true}),[selected,setSelected]=useState<Template|null>(null),[view,setView]=useState<"review"|"templates"|"history">("review");
 let current=false;try{checkSession(scope);current=true;}catch{}const data=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 const editable=!!data&&["draft","scheduled"].includes(data.jobStatus)&&!disabled;
 return <div className="grid gap-3">{q.isFetching&&<p role="status">Checking intake…</p>}{q.isError&&<p role="alert">Intake unavailable. Configured job progression will fail closed while the feature is enabled.</p>}{data&&<><IntakeStatus data={data}/><nav aria-label="Intake views" className="flex gap-2 flex-wrap">{(["review","templates","history"] as const).map(v=><Button key={v} variant={view===v?"default":"outline"} aria-pressed={view===v} onClick={()=>setView(v)}>{v}</Button>)}</nav>{view==="templates"&&<TemplateLibrary scope={scope} disabled={!editable} onSelect={t=>{setSelected(t);setView("review");}}/>}{view==="history"&&<AssessmentHistory scope={scope}/>}
 {view==="review"&&(selected||data.assessment?.template? <AssessmentEditor key={(selected??data.assessment!.template).id+":"+(data.assessment?.version??0)} scope={scope} template={selected??data.assessment!.template} previous={data.assessment} disabled={!editable} onSaved={()=>{setSelected(null);void cache.invalidateQueries({queryKey:key});void cache.invalidateQueries({queryKey:["job-intake-history",scope.companyId,scope.actorId,scope.jobId]});}}/>:<Button disabled={!editable} onClick={()=>setView("templates")}>Choose questionnaire</Button>)}</>}</div>;
}
export default function JobIntakeWorkspace({scope,disabled}:{scope:Scope;disabled:boolean}){const [open,setOpen]=useState(false);return <Card className="p-3 space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">Structured job intake</h2><Button variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Close":"Open"}</Button></div>{open&&<Intake scope={scope} disabled={disabled}/>}</Card>;}
