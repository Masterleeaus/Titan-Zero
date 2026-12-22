import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {loadQueue,checkSession} from "@/lib/field-capture-api";
import type {Scope,Mode} from "@/lib/field-capture-contract";
import {PageBar} from "./CaptureControls";
import {CommitmentStatus} from "./CommitmentStatus";
export function CaptureQueue({scope,mode,select}:{scope:Scope;mode:Mode;select:(id:string)=>void}){const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["field-capture-queue",scope.companyId,scope.actorId,scope.jobId,mode,offset],queryFn:()=>loadQueue(scope,mode,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});let current=false;try{checkSession(scope);current=true;}catch{}const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-2"><PageBar offset={offset} setOffset={setOffset} more={p?.hasMore??false} busy={q.isFetching}/>{q.isFetching&&<p role="status">Checking queue…</p>}{q.isError&&<p role="alert">Queue unavailable.</p>}{p?.rows.map(r=><Card key={r.id} className="p-3 space-y-2"><CommitmentStatus row={r}/><p className="text-xs break-words">{r.originalText.slice(0,160)}</p><Button variant="outline" onClick={()=>select(r.id)}>Review original</Button></Card>)}{p?.rows.length===0&&<p>No matching captures on this page.</p>}</section>;}
