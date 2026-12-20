import {Card} from "@/components/ui/card";
import type {Monthly} from "@/lib/business-reporting-contract";
export function StaffReport({report}:{report:Monthly}){
 const o=report.operations;
 return <section className="space-y-3"><h2 className="text-lg font-semibold">Assigned visit workload</h2><p className="text-sm">Recorded scheduling demand, not actual attendance, payroll or staff performance. Cancelled visits excluded from planned minutes. Staff identities are canonical IDs.</p>{o.staffTruncated&&<p role="status">Showing the first 100 groups.</p>}
 <div className="grid gap-2 md:grid-cols-2">{o.staff.map(s=><Card className="p-3" key={s.staffId??"unassigned"}><h3 className="break-all font-medium">{s.staffId??"Unassigned"}</h3><p>{s.scheduledVisits} visits · {s.completedVisits} completed</p><p>Planned minutes: {s.plannedMinutes===null?"Unknown":s.plannedMinutes.toFixed(1)}</p>{s.invalidIntervals>0&&<p role="alert">{s.invalidIntervals} invalid intervals</p>}</Card>)}</div></section>;
}
