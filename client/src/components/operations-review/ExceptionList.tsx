import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {exceptions,checkSession} from "@/lib/operations-review-api";
import {bucketLabels} from "@/lib/operations-review-labels";
import type {Scope,Bucket} from "@/lib/operations-review-contract";
import {PageBar,ReadState,ObservationTime} from "./ReviewControls";
import {ExceptionDetail} from "./ExceptionDetail";
export function ExceptionList({scope,bucket}:{scope:Scope;bucket:Bucket}){const [offset,setOffset]=useState(0);let current=false;try{checkSession(scope);current=true;}catch{}
 const q=useQuery({queryKey:["operations-exceptions",scope.companyId,scope.actorId,bucket,offset],queryFn:()=>exceptions(scope,bucket,offset),enabled:current,retry:false,gcTime:0,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-2"><h4 className="font-semibold">{bucketLabels[bucket].title}</h4><ReadState busy={q.isFetching} error={q.isError} retry={()=>void q.refetch()}/>{p&&<><ObservationTime at={p.observedAt}/><PageBar offset={offset} setOffset={setOffset} more={p.hasMore} busy={q.isFetching}/>{p.rows.map(r=><ExceptionDetail key={r.id} row={r} scope={scope}/>)}{p.rows.length===0&&<p>No matching records on this page.</p>}</>}</section>;
}
