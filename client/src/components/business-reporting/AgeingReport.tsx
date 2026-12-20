import {Card} from "@/components/ui/card";
import {Money} from "./ReportControls";
import type {Monthly} from "@/lib/business-reporting-contract";
const names={current:"Current", "1_30":"Up to 30 days overdue","31_60":"31–60 days overdue","61_plus":"Over 60 days overdue",due_date_unknown:"Due date unknown"};
export function AgeingReport({report}:{report:Monthly}){
 return <section className="space-y-3"><h2 className="text-lg font-semibold">Current receivables ageing</h2><p className="text-sm">Open unpaid service invoice balances as observed now, regardless of selected issue month. Exact elapsed-day ranges.</p>{report.financial.map(r=><Card key={r.currency} className="p-4"><h3 className="font-semibold">{r.currency}</h3><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">{r.ageing.map(a=><div key={a.bucket} className="rounded border p-2"><p className="text-xs">{names[a.bucket]}</p><p className="font-semibold"><Money value={a.balanceCents} currency={r.currency}/></p><p className="text-xs">{a.count} records</p>{a.invalidCount>0&&<p role="alert" className="text-xs">Reconcile {a.invalidCount}</p>}</div>)}</div></Card>)}</section>;
}
