import {useState,type FormEvent} from "react";
import {useQuery} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {search,checkSession} from "@/lib/operations-review-api";
import {searchKinds,type SearchKind,type Scope} from "@/lib/operations-review-contract";
import {SearchResult} from "./SearchResult";
import {PageBar,ReadState,ObservationTime} from "./ReviewControls";
export function SearchPanel({scope}:{scope:Scope}){
 const [draft,setDraft]=useState(""),[filter,setFilter]=useState<SearchKind>("all"),[request,setRequest]=useState<{q:string;kind:SearchKind}|null>(null),[offset,setOffset]=useState(0);
 let current=false;try{checkSession(scope);current=true;}catch{}
 const q=useQuery({queryKey:["operations-search",scope.companyId,scope.actorId,request,offset],queryFn:()=>search(scope,request!.q,request!.kind,offset),enabled:!!request&&current,retry:false,gcTime:0,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 const p=current&&request&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 function submit(e:FormEvent){e.preventDefault();if(!current||draft.trim().length<2)return;setOffset(0);setRequest({q:draft.trim(),kind:filter});}
 return <section className="space-y-3"><form className="grid gap-2" onSubmit={submit}><label className="grid gap-1">Search by name, job title or record ID<Input value={draft} minLength={2} maxLength={80} onChange={e=>setDraft(e.target.value)}/></label><label className="grid gap-1">Record type<select className="h-10 rounded border bg-background px-2" value={filter} onChange={e=>setFilter(e.target.value as SearchKind)}>{searchKinds.map(k=><option key={k} value={k}>{k}</option>)}</select></label><Button type="submit" disabled={!current||draft.trim().length<2||q.isFetching}>Search current company</Button></form><ReadState busy={q.isFetching} error={q.isError} retry={()=>void q.refetch()}/>{p&&<><ObservationTime at={p.observedAt}/><PageBar offset={offset} setOffset={setOffset} more={p.hasMore} busy={q.isFetching}/>{p.rows.map(row=><SearchResult key={row.kind+":"+row.id} row={row} scope={scope}/>)}{p.rows.length===0&&<p>No matching records on this page.</p>}</>}</section>;
}
