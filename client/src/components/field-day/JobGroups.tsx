import {Card} from "@/components/ui/card";
import type {FieldDay} from "@/lib/field-day-contract";
import {formatMinutes} from "@/lib/field-day-date";
export function JobGroups({data}:{data:FieldDay}){return <section className="space-y-2"><h3 className="font-semibold">Work grouped by job</h3>{data.groups.length===0&&<p>No jobs in this day.</p>}{data.groups.map(g=><Card key={g.jobId} className="space-y-1 p-3"><p className="font-medium break-words">{g.title}</p><p>{g.visitIds.length} visits · {g.completed} completed · {g.cancelled} cancelled</p><p>Summed planned demand: {formatMinutes(g.plannedMinutes)}</p></Card>)}</section>;}
