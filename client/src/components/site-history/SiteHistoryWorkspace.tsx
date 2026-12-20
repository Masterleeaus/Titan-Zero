import {useState} from "react";
import {Button} from "@/components/ui/button";
import {assertSiteSession} from "@/lib/site-history-api";
import type {Scope} from "@/lib/site-history-contract";
import {IssuesPanel} from "./IssuesPanel";
import {NotesPanel} from "./NotesPanel";
import {ConditionsPanel} from "./ConditionsPanel";
import {ServicesPanel} from "./ServicesPanel";
import {TimelinePanel} from "./TimelinePanel";
import {RecurringPanel} from "./RecurringPanel";
const tabs=["Issues","Conditions","Notes","Service history","Timeline","Recurring review"] as const;
export default function SiteHistoryWorkspace({scope}:{scope:Scope}){
 const [open,setOpen]=useState(false),[tab,setTab]=useState<typeof tabs[number]>("Issues");let current=false;try{assertSiteSession(scope);current=true;}catch{}
 if(!current)return null;
 return <section className="space-y-3 border-t pt-3"><Button type="button" variant="outline" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?"Close site history":"Open site history"}</Button>{open&&<><nav aria-label="Site history sections" className="flex flex-wrap gap-1">{tabs.map(t=><Button key={t} type="button" variant={t===tab?"default":"outline"} aria-pressed={t===tab} onClick={()=>setTab(t)}>{t}</Button>)}</nav>{tab==="Issues"&&<IssuesPanel scope={scope}/>}
 {tab==="Conditions"&&<ConditionsPanel scope={scope}/>}
 {tab==="Notes"&&<NotesPanel scope={scope}/>}
 {tab==="Service history"&&<ServicesPanel scope={scope}/>}
 {tab==="Timeline"&&<TimelinePanel scope={scope}/>}
 {tab==="Recurring review"&&<RecurringPanel scope={scope}/>}</>}</section>;
}
