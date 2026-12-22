import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {activity,checkSession} from "@/lib/operations-review-api";
import {activityLabels} from "@/lib/operations-review-labels";
import {activityKinds,type ActivityKind,type Scope} from "@/lib/operations-review-contract";
import {ActivityEvent} from "./ActivityEvent";
import {PageBar,ReadState,ObservationTime} from "./ReviewControls";
export function ActivityPanel({scope}:{scope:Scope}){const [kind,setKind]=useState<ActivityKind>("all"),[days,setDays]=useState<7|14|30>(7),[offset,setOffset]=useState(0);let current=false;try{checkSession(scope);current=true;}catch{}
 const q=useQuery({queryKey:["operations-activity",scope.companyId,scope.actorId,kind,days,offset],queryFn:()=>activity(scope,kind,days,offset),enabled:current,retry:false,gcTime:0,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <section className="space-y-3"><p className="text-sm">Recorded milestones only, not a complete audit log or inferred historical transitions.</p><div className="grid gap-2 sm:grid-cols-2"><label className="grid gap-1">Time window<select value={days} className="rounded border bg-background p-2" onChange={e=>{setDays(Number(e.target.value) as 7|14|30);setOffset(0);}}>{[7,14,30].map(n=><option key={n} value={n}>{n} days</option>)}</select></label><label className="grid gap-1">Activity type<select value={kind} className="rounded border bg-background p-2" onChange={e=>{setKind(e.target.value as ActivityKind);setOffset(0);}}>{activityKinds.map(k=><option key={k} value={k}>{activityLabels[k]}</option>)}</select></label></div><ReadState busy={q.isFetching} error={q.isError} retry={()=>void q.refetch()}/>{p&&<><ObservationTime at={p.observedAt}/><PageBar offset={offset} setOffset={setOffset} more={p.hasMore} busy={q.isFetching}/>{p.rows.map(row=><ActivityEvent key={row.kind+":"+row.id} row={row} scope={scope}/>)}{p.rows.length===0&&<p>No recorded milestones in this window.</p>}</>}</section>;
}
