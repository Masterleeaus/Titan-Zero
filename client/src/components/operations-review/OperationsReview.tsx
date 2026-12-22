import {useState} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {checkSession} from "@/lib/operations-review-api";
import type {Scope} from "@/lib/operations-review-contract";
import {ExceptionsPanel} from "./ExceptionsPanel";
import {SearchPanel} from "./SearchPanel";
import {ActivityPanel} from "./ActivityPanel";
const views=["exceptions","search","activity"] as const;
export default function OperationsReview({scope}:{scope:Scope}){const [open,setOpen]=useState(false),[view,setView]=useState<typeof views[number]>("exceptions");let current=false;try{checkSession(scope);current=true;}catch{}
 if(!current)return null;
 return <Card className="space-y-3 p-4"><div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">Operational review</h3><Button type="button" variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Collapse":"Open"}</Button></div>{open&&<><nav aria-label="Operational review views" className="flex flex-wrap gap-2">{views.map(v=><Button key={v} type="button" variant={view===v?"default":"outline"} aria-pressed={view===v} onClick={()=>setView(v)}>{v}</Button>)}</nav>{view==="exceptions"&&<ExceptionsPanel scope={scope}/>} {view==="search"&&<SearchPanel scope={scope}/>} {view==="activity"&&<ActivityPanel scope={scope}/>}</>}</Card>;
}
