import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card} from "@/components/ui/card";
import {loadHistory,checkSession} from "@/lib/field-capture-api";
import type {Scope} from "@/lib/field-capture-contract";
import {PageBar} from "./CaptureControls";
export function ReviewHistory({scope,id}:{scope:Scope;id:string}){const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["field-capture-history",scope.companyId,scope.actorId,scope.jobId,id,offset],queryFn:()=>loadHistory(scope,id,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-2"><h4 className="font-semibold">Immutable review events</h4><PageBar offset={offset} setOffset={setOffset} more={p?.hasMore??false} busy={q.isFetching}/>{q.isError&&<p role="alert">Review history unavailable.</p>}{p?.rows.map(r=><Card key={r.id} className="p-2"><p>v{r.version} · {r.action} · {r.recordedAt}</p><p className="whitespace-pre-wrap break-words">{r.reason}</p>{r.title&&<p>{r.title}</p>}</Card>)}{p?.rows.length===0&&<p>No recorded reviews.</p>}</section>;}
