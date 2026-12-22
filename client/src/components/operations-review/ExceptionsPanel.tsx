import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {summary,checkSession} from "@/lib/operations-review-api";
import type {Scope,Bucket} from "@/lib/operations-review-contract";
import {BucketCards} from "./BucketCards";
import {ExceptionList} from "./ExceptionList";
import {ReadState,ObservationTime} from "./ReviewControls";
export function ExceptionsPanel({scope}:{scope:Scope}){const [selected,setSelected]=useState<Bucket|null>(null);let current=false;try{checkSession(scope);current=true;}catch{}
 const q=useQuery({queryKey:["operations-exception-summary",scope.companyId,scope.actorId],queryFn:()=>summary(scope),enabled:current,retry:false,gcTime:0,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-3"><p className="text-sm">Operational record exceptions, separate from governance approvals. Counts may overlap; they do not authorize automatic actions.</p><Button type="button" variant="outline" disabled={!current||q.isFetching} onClick={()=>{setSelected(null);void q.refetch();}}>Refresh exceptions</Button><ReadState busy={q.isFetching} error={q.isError} retry={()=>void q.refetch()}/>{p&&<><ObservationTime at={p.observedAt}/><BucketCards summary={p} selected={selected} select={b=>setSelected(selected===b?null:b)}/>{selected&&<ExceptionList key={selected} scope={scope} bucket={selected}/>}</>}</section>;
}
