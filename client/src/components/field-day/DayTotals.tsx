import {Card} from "@/components/ui/card";
import type {FieldDay} from "@/lib/field-day-contract";
import {formatMinutes} from "@/lib/field-day-date";
export function DayTotals({data}:{data:FieldDay}){const values=[["Assigned visits",String(data.visits.length)],["Completed",String(data.visits.filter(v=>v.status==="completed").length)],["Scheduled coverage",formatMinutes(data.schedule.coveredMinutes)],["Recorded visit intervals",formatMinutes(data.recordedVisitMinutes)]];
 return <section className="grid gap-2 sm:grid-cols-2">{values.map(([label,v])=><Card key={label} className="p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold text-lg">{v}</p></Card>)}<p className="col-span-full text-xs">Recorded arrival-to-completion intervals are not verified working hours, paid time or attendance.</p></section>;}
