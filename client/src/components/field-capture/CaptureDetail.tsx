import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {loadDetail,checkSession} from "@/lib/field-capture-api";
import type {Scope} from "@/lib/field-capture-contract";
import {OriginalEvidence} from "./OriginalEvidence";
import {CommitmentStatus} from "./CommitmentStatus";
import {ReviewEditor} from "./ReviewEditor";
import {ReviewHistory} from "./ReviewHistory";
export function CaptureDetail({scope,id,disabled,onSaved}:{scope:Scope;id:string;disabled:boolean;onSaved:()=>void}){
 const [history,setHistory]=useState(false),q=useQuery({queryKey:["field-capture-detail",scope.companyId,scope.actorId,scope.jobId,id],queryFn:()=>loadDetail(scope,id),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});let current=false;try{checkSession(scope);current=true;}catch{}const row=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data.item:undefined;
 return <Card className="p-3 space-y-3">{q.isFetching&&<p role="status">Checking evidence…</p>}{q.isError&&<p role="alert">Capture unavailable.</p>}{row&&<><CommitmentStatus row={row}/><OriginalEvidence row={row}/><ReviewEditor key={row.id+":"+row.status.version} scope={scope} row={row} disabled={disabled} onSaved={()=>{void q.refetch();onSaved();}}/><Button variant="outline" onClick={()=>setHistory(!history)}>{history?"Close history":"Review history"}</Button>{history&&<ReviewHistory scope={scope} id={id}/>}</>}</Card>;
}
