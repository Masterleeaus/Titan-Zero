import {Card} from "@/components/ui/card";
import type {FieldDay} from "@/lib/field-day-contract";
import {displayTime,formatMinutes} from "@/lib/field-day-date";
export function ScheduleGaps({data}:{data:FieldDay}){return <section className="space-y-2"><h3 className="font-semibold">Unscheduled intervals</h3><p className="text-sm">Interior gaps of at least 15 minutes between assigned visits. Travel, breaks and other activity may occupy them; no missing-time claim is made.</p>{data.schedule.gaps.length===0&&<p>No interior gap at this threshold.</p>}{data.schedule.gaps.map(g=><Card key={g.start} className="p-3"><p>{displayTime(g.start,data.window.timezone)} – {displayTime(g.end,data.window.timezone)}</p><p>{formatMinutes(g.minutes)}</p></Card>)}</section>;}
