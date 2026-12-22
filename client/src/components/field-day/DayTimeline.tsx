import {Card} from "@/components/ui/card";
import type {FieldDay} from "@/lib/field-day-contract";
import {displayTime} from "@/lib/field-day-date";
export function DayTimeline({data}:{data:FieldDay}){return <section className="space-y-2"><h3 className="font-semibold">Planned and recorded activity</h3>{data.timeline.length===0&&<p>No visit events in this day.</p>}{data.timeline.map(t=><Card key={t.visitId+":"+t.kind} className="space-y-1 p-3"><p className="text-xs">{t.kind==="planned"?"Scheduled interval":"Recorded "+t.kind} · {displayTime(t.at,data.window.timezone)}{t.end?" – "+displayTime(t.end,data.window.timezone):""}</p><p className="font-medium break-words">{t.title}</p><p className="text-xs">Current status: {t.status.replaceAll("_"," ")}</p></Card>)}</section>;}
