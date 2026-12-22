import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card} from "@/components/ui/card";
import {getHistory,checkSession} from "@/lib/job-intake-api";
import type {Scope} from "@/lib/job-intake-contract";
import {PageBar} from "./IntakeControls";
export function AssessmentHistory({scope}:{scope:Scope}){const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["job-intake-history",scope.companyId,scope.actorId,scope.jobId,offset],queryFn:()=>getHistory(scope,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-2"><h3 className="font-semibold">Immutable intake history</h3><PageBar offset={offset} setOffset={setOffset} more={p?.hasMore??false} busy={q.isFetching}/>{q.isError&&<p role="alert">History unavailable.</p>}{p?.rows.map(a=><Card className="space-y-1 p-3" key={a.id}><p className="font-medium">Assessment v{a.version} · {a.decision.replaceAll("_"," ")}</p><p>Template: {a.template.config.name} v{a.template.version}</p><p>{a.reason}</p><p className="text-xs">{a.recordedAt} · {a.missing.length} missing</p><details><summary>Recorded answers</summary>{a.template.config.questions.filter(q=>a.visible.includes(q.id)).map(q=><p key={q.id}>{q.label}: {a.answers[q.id]===null?"Not recorded":String(a.answers[q.id])}</p>)}</details></Card>)}{p?.rows.length===0&&<p>No recorded assessments.</p>}</section>;
}
