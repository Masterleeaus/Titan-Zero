import {Card} from "@/components/ui/card";
import {recordHref} from "@/lib/business-record-links";
import {service,type Scope} from "@/lib/site-history-contract";
import {useSitePage} from "@/lib/site-history-hooks";
import {LoadNotice,PageBar,formatDate} from "./SiteControls";
export function ServicesPanel({scope}:{scope:Scope}){const p=useSitePage(scope,"/services",service);return <div className="grid gap-3"><p className="text-sm">Completed work orders at this property. Invoice status is a record, not bank settlement evidence.</p><PageBar {...p} hasMore={p.data?.hasMore??false} busy={p.q.isFetching}/><LoadNotice error={p.q.error} busy={p.q.isFetching} empty={p.data?.rows.length===0}/>{p.data?.rows.map(r=><Card className="p-3 space-y-2" key={r.id}><a className="font-semibold underline" href={recordHref("job",r.id,scope.companyId)??"#"}>{r.title}</a><p>Completed: {formatDate(r.completedAt)}</p><p>Last completed visit: {formatDate(r.lastVisitAt)}</p>{r.invoiceId&&<a className="underline" href={recordHref("invoice",r.invoiceId,scope.companyId)??"#"}>Invoice · {r.invoiceStatus}</a>}</Card>)}</div>;}
