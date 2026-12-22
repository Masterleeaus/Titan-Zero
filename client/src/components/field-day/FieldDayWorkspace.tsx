import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {loadFieldDay,checkFieldSession} from "@/lib/field-day-api";
import {localDate,supportedZone,formatMinutes,displayTime} from "@/lib/field-day-date";
import type {Scope} from "@/lib/field-day-contract";
import {DayPicker} from "./DayPicker";
import {NextVisitCard} from "./NextVisitCard";
import {DayTotals} from "./DayTotals";
import {DayTimeline} from "./DayTimeline";
import {ScheduleGaps} from "./ScheduleGaps";
import {ScheduleConflicts} from "./ScheduleConflicts";
import {JobGroups} from "./JobGroups";
import {ReviewChecklist} from "./ReviewChecklist";
import {EvidenceExceptions} from "./EvidenceExceptions";
const tabs=["Today overview","Timeline","Review"] as const;
function DayView({scope}:{scope:Scope}){
 const [zone,setZone]=useState(()=>{const z=Intl.DateTimeFormat().resolvedOptions().timeZone;return supportedZone(z)?z:"UTC";}),[date,setDate]=useState(()=>localDate(new Date(),Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC")),[tab,setTab]=useState<typeof tabs[number]>("Today overview");
 const valid=/^(20[0-9]{2}|2100)-\d{2}-\d{2}$/.test(date)&&supportedZone(zone);
 const q=useQuery({queryKey:["field-day",scope.companyId,scope.actorId,date,zone],queryFn:()=>loadFieldDay(scope,date,zone),enabled:valid,retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,refetchInterval:30000});
 let current=false;try{checkFieldSession(scope);current=true;}catch{}
 const data=current&&valid&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <div className="space-y-4"><DayPicker date={date} zone={zone} setDate={setDate} setZone={setZone} busy={q.isFetching}/><nav aria-label="Field day views" className="flex flex-wrap gap-2">{tabs.map(t=><Button key={t} variant={tab===t?"default":"outline"} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</Button>)}</nav>{!current&&<p role="alert">Session changed.</p>}{q.isFetching&&<p role="status">Checking assigned visits…</p>}{q.isError&&<div><p role="alert">Day unavailable. Check date, timezone and assignment scope.</p><Button variant="outline" onClick={()=>void q.refetch()}>Retry</Button></div>}{data&&<><p className="text-xs">Observed {displayTime(data.observedAt,zone)} · calendar day length {formatMinutes(data.window.minutes)}</p>{tab==="Today overview"&&<><NextVisitCard data={data}/><DayTotals data={data}/><JobGroups data={data}/></>}{tab==="Timeline"&&<><DayTimeline data={data}/><ScheduleGaps data={data}/></>}{tab==="Review"&&<><ReviewChecklist data={data}/><EvidenceExceptions data={data}/><ScheduleConflicts data={data}/></>}</>}</div>;
}
export default function FieldDayWorkspace({scope}:{scope:Scope}){const [open,setOpen]=useState(true);return <Card className="space-y-3 p-4"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">My day</h2><Button variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Collapse":"Open"}</Button></div>{open&&<DayView scope={scope}/>}</Card>;}
