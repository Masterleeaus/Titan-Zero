import {useState} from "react";
import {Card} from "@/components/ui/card";
import {issue,type Scope} from "@/lib/site-history-contract";
import {useSitePage} from "@/lib/site-history-hooks";
import {IssueCreate} from "./IssueCreate";
import {IssueReview} from "./IssueReview";
import {PageBar,LoadNotice,formatDate} from "./SiteControls";
function IssueList({scope,filter}:{scope:Scope;filter:string}){
 const p=useSitePage(scope,"/issues",issue,{status:filter});
 return <section className="grid gap-3"><IssueCreate scope={scope} disabled={!p.data}/><PageBar {...p} hasMore={p.data?.hasMore??false} busy={p.q.isFetching}/><LoadNotice error={p.q.error} busy={p.q.isFetching} empty={p.data?.rows.length===0}/>
 {p.data?.rows.map(r=><Card key={r.id+":"+r.revision} className="grid gap-2 p-3"><h4 className="font-semibold">{r.title}</h4><p>{r.area} · {r.severity} · {r.status}</p><p className="whitespace-pre-wrap break-words text-sm">{r.description??"No description"}</p><p className="text-xs">Recorded occurrences: {r.occurrenceCount} · Last noted {formatDate(r.lastNotedAt)}</p>{r.resolvedNote&&<p>Resolution evidence: {r.resolvedNote}</p>}<IssueReview scope={scope} row={r}/></Card>)}</section>;
}
export function IssuesPanel({scope}:{scope:Scope}){const [filter,setFilter]=useState("active");return <div className="grid gap-2"><label className="grid gap-1">Issue filter<select className="rounded border bg-background p-2" value={filter} onChange={e=>setFilter(e.target.value)}>{["active","all","open","monitoring","resolved","referred"].map(s=><option key={s}>{s}</option>)}</select></label><IssueList key={filter} scope={scope} filter={filter}/></div>;}
