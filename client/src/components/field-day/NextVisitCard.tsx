import {Card} from "@/components/ui/card";
import type {FieldDay} from "@/lib/field-day-contract";
import {displayTime} from "@/lib/field-day-date";
export function NextVisitCard({data}:{data:FieldDay}){const v=data.visits.find(x=>x.id===data.nextVisitId);return <Card className="space-y-2 p-4"><h3 className="font-semibold">Next or active visit</h3>{v?<><p className="text-lg font-medium break-words">{v.title}</p><p>{displayTime(v.scheduledStart,data.window.timezone)} · {v.status.replaceAll("_"," ")}</p><a className="underline text-sm" href="#assigned-visit-list">Open current assignments to record activity</a></>:<p>No next visit in this selected day.</p>}<p className="text-xs">Assignment changes and visit actions remain in the existing visit workflow.</p></Card>;}
