import {Card} from "@/components/ui/card";
import {observation,type Scope} from "@/lib/site-history-contract";
import {useSitePage} from "@/lib/site-history-hooks";
import {ObservationForm} from "./ObservationForm";
import {LoadNotice,PageBar,formatDate} from "./SiteControls";
export function NotesPanel({scope}:{scope:Scope}){const p=useSitePage(scope,"/observations",observation,{kind:"note"});return <div className="grid gap-3"><p className="text-sm">Internal append-only notes, not customer-facing. Add a new correction rather than editing previous evidence.</p><ObservationForm scope={scope} kind="note" disabled={!p.data}/><PageBar {...p} hasMore={p.data?.hasMore??false} busy={p.q.isFetching}/><LoadNotice error={p.q.error} busy={p.q.isFetching} empty={p.data?.rows.length===0}/>{p.data?.rows.map(r=><Card className="p-3 space-y-1" key={r.id}>{r.pinned&&<p className="font-medium">Pinned</p>}<p className="whitespace-pre-wrap break-words">{r.body}</p><p className="text-xs">{formatDate(r.createdAt)}{r.visitId?" · Linked visit "+r.visitId:""}</p></Card>)}</div>;}
