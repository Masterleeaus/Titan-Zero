import {Card} from "@/components/ui/card";
import type {Monthly} from "@/lib/business-reporting-contract";
export function OperationsReport({report}:{report:Monthly}){
 const o=report.operations;
 return <section className="space-y-3"><h2 className="text-lg font-semibold">Operations and sales</h2><p className="text-sm">Current status of jobs and quotes created in the month; visits scheduled in the month. Approved share is not a lead conversion probability.</p><div className="grid gap-3 md:grid-cols-3">
 {([["Jobs",o.jobStatuses],["Quotes",o.quoteStatuses],["Visits",o.visitStatuses]] as const).map(([label,rows])=><Card className="space-y-2 p-4" key={label}><h3 className="font-semibold">{label}</h3>{rows.map(r=><div className="flex justify-between gap-2 text-sm" key={r.status}><span>{r.status.replaceAll("_"," ")}</span><span>{r.count}</span></div>)}</Card>)}</div><p>Approved share of created quotes: {o.approvedQuoteShare===null?"No quotes":(o.approvedQuoteShare*100).toFixed(1)+"%"}</p></section>;
}
