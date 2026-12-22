import {useState} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {getTemplates,checkSession} from "@/lib/job-intake-api";
import type {Scope,Template} from "@/lib/job-intake-contract";
import {PageBar} from "./IntakeControls";
import {TemplateEditor} from "./TemplateEditor";
export function TemplateLibrary({scope,disabled,onSelect}:{scope:Scope;disabled:boolean;onSelect:(t:Template)=>void}){
 const [offset,setOffset]=useState(0),[edit,setEdit]=useState<Template|"new"|null>(null),cache=useQueryClient(),key=["job-intake-templates",scope.companyId,scope.actorId];
 const q=useQuery({queryKey:[...key,offset],queryFn:()=>getTemplates(scope,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="grid gap-2"><h3 className="font-semibold">Questionnaire library</h3><p className="text-xs">Owner can publish; managers may select an active template. Existing job versions remain pinned.</p><Button disabled={disabled||!p||edit!==null} onClick={()=>setEdit("new")}>New template</Button><PageBar offset={offset} setOffset={setOffset} more={p?.hasMore??false} busy={q.isFetching||edit!==null}/>{q.isError&&<p role="alert">Template library unavailable.</p>}{current&&edit!==null&&<TemplateEditor key={edit==="new"?"new":edit.id} scope={scope} disabled={disabled} row={edit==="new"?null:edit} onSaved={()=>{setEdit(null);void cache.invalidateQueries({queryKey:key});}}/>}{p?.rows.map(t=><Card key={t.id} className="grid gap-2 p-3"><h4 className="font-medium">{t.config.name} · v{t.version}</h4><p>{t.config.category} · {t.config.questions.length} questions · {t.config.active?"Active":"Inactive"}</p><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled||edit!==null} onClick={()=>setEdit(t)}>Revise</Button><Button variant="outline" disabled={disabled||!t.config.active||edit!==null} onClick={()=>onSelect(t)}>Use for job</Button></div></Card>)}</section>;
}
