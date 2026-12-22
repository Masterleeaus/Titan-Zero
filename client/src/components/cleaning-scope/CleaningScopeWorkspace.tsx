import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {services,checkSession} from "@/lib/cleaning-scope-api";
import type {Scope} from "@/lib/cleaning-scope-contract";
import {TemplateList} from "./TemplateList";
import {PageBar,Money} from "./Controls";
function Catalogue({scope}:{scope:Scope}){const [offset,setOffset]=useState(0),[selected,setSelected]=useState<string|null>(null);
 const q=useQuery({queryKey:["cleaning-scope",scope.companyId,scope.actorId,"services",offset],queryFn:()=>services(scope,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 const service=p?.rows.find(s=>s.id===selected);
 return <div className="space-y-3"><p className="text-sm">Use existing service rates. Configure owner-reviewed scope, materials and tier differences; previews are non-binding and never change existing quotes.</p><PageBar offset={offset} setOffset={n=>{setSelected(null);setOffset(n);}} more={p?.hasMore??false} busy={q.isFetching}/>{q.isFetching&&<p role="status">Checking catalogue…</p>}{q.isError&&<p role="alert">Catalogue unavailable.</p>}<div className="grid gap-2">{p?.rows.map(s=><Button key={s.id} variant={selected===s.id?"default":"outline"} onClick={()=>setSelected(s.id)}>{s.name} · <Money cents={s.rateCents} currency={s.currency}/>{s.active?"":" · inactive"}</Button>)}</div>{service&&<TemplateList key={service.id+":"+service.version} scope={scope} service={service}/>}</div>;
}
export default function CleaningScopeWorkspace({scope}:{scope:Scope}){const [open,setOpen]=useState(false);return <Card className="space-y-3 p-4"><div className="flex justify-between gap-2"><h2 className="font-semibold">Cleaning price book and scope templates</h2><Button variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Close":"Open"}</Button></div>{open&&<Catalogue scope={scope}/>}</Card>;}
