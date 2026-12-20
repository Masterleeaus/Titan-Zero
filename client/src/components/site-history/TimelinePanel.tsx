import {Card} from "@/components/ui/card";
import {recordHref} from "@/lib/business-record-links";
import {timeline,type Scope} from "@/lib/site-history-contract";
import {useSitePage} from "@/lib/site-history-hooks";
import {LoadNotice,PageBar,formatDate} from "./SiteControls";
export function TimelinePanel({scope}:{scope:Scope}){const p=useSitePage(scope,"/timeline",timeline);return <div className="grid gap-3"><p className="text-sm">Recorded activity and current record status, not a complete historical state reconstruction.</p><PageBar {...p} hasMore={p.data?.hasMore??false} busy={p.q.isFetching}/><LoadNotice error={p.q.error} busy={p.q.isFetching} empty={p.data?.rows.length===0}/>{p.data?.rows.map(r=>{const kind=r.kind==="visit"?"job":r.kind;const href=r.linkId&&(kind==="job"||kind==="quote"||kind==="invoice")?recordHref(kind,r.linkId,scope.companyId):null;return <Card className="p-3 space-y-1" key={r.kind+":"+r.id}><p className="text-xs">{r.kind} · {formatDate(r.at)}</p>{href?<a className="underline font-semibold" href={href}>{r.label}</a>:<h4 className="font-semibold">{r.label}</h4>}<p className="whitespace-pre-wrap break-words">{r.detail}</p></Card>;})}</div>;}
