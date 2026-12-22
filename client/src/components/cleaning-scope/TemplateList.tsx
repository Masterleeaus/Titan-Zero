import {useState} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {templates,checkSession} from "@/lib/cleaning-scope-api";
import type {Scope,Service,Revision} from "@/lib/cleaning-scope-contract";
import {TemplateEditor} from "./TemplateEditor";
import {TierPreview} from "./TierPreview";
import {PageBar} from "./Controls";
export function TemplateList({scope,service}:{scope:Scope;service:Service}){
 const [offset,setOffset]=useState(0),[edit,setEdit]=useState<Revision|"new"|null>(null),[selected,setSelected]=useState<string|null>(null);const cache=useQueryClient(),key=["cleaning-scope",scope.companyId,scope.actorId,service.id];
 const q=useQuery({queryKey:[...key,offset],queryFn:()=>templates(scope,service.id,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="grid gap-3"><h3 className="font-semibold">{service.name} · service version {service.version}</h3><Button disabled={!p||edit!==null} onClick={()=>setEdit("new")}>New scope template</Button>{q.isError&&<p role="alert">Templates unavailable.</p>}{q.isFetching&&<p role="status">Checking templates…</p>}<PageBar offset={offset} setOffset={setOffset} more={p?.hasMore??false} busy={q.isFetching||edit!==null}/>{current&&edit!==null&&<TemplateEditor key={edit==="new"?"new":edit.id} scope={scope} service={service} revision={edit==="new"?null:edit} onSaved={()=>{setEdit(null);void cache.invalidateQueries({queryKey:key});}}/>}{p?.rows.map(row=><Card key={row.id} className="grid gap-2 p-3"><h4 className="font-semibold">{row.config.name} · revision {row.version}</h4><p>{row.config.category} · {row.config.active?"Active":"Inactive"} · {row.config.tasks.length} tasks</p>{row.serviceVersion!==service.version&&<p role="alert">Service version changed; publish a reviewed revision before preview.</p>}<div className="flex gap-2"><Button variant="outline" disabled={edit!==null} onClick={()=>setEdit(row)}>Revise template</Button><Button variant="outline" disabled={!row.config.active||row.serviceVersion!==service.version||!service.active} onClick={()=>setSelected(selected===row.id?null:row.id)}>{selected===row.id?"Close preview":"Preview tiers"}</Button></div>{selected===row.id&&row.serviceVersion===service.version&&row.config.active&&service.active&&<TierPreview key={row.id} scope={scope} row={row}/>}</Card>)}{p?.rows.length===0&&<p>No scope templates yet.</p>}</section>;
}
