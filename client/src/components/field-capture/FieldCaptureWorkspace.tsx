import {useState} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {checkSession} from "@/lib/field-capture-api";
import type {Scope,Mode} from "@/lib/field-capture-contract";
import {CaptureForm} from "./CaptureForm";
import {CaptureQueue} from "./CaptureQueue";
import {CaptureDetail} from "./CaptureDetail";
function CaptureView({scope,disabled}:{scope:Scope;disabled:boolean}){
 const cache=useQueryClient(),[mode,setMode]=useState<Mode>("review"),[selected,setSelected]=useState<string|null>(null);let current=false;try{checkSession(scope);current=true;}catch{}
 function refresh(){for(const prefix of ["field-capture-queue","field-capture-history"])void cache.invalidateQueries({queryKey:[prefix,scope.companyId,scope.actorId,scope.jobId]});}
 if(!current)return <p role="alert">Company session changed.</p>;
 return <div className="space-y-3"><p className="text-sm">Internal job-linked capture and reviewed commitments. No automatic communications, binary uploads, recording or durable offline storage.</p><CaptureForm scope={scope} disabled={disabled} onSaved={refresh}/><nav aria-label="Capture views" className="flex gap-2 flex-wrap">{(["review","commitments","all"] as const).map(v=><Button key={v} variant={mode===v?"default":"outline"} aria-pressed={mode===v} onClick={()=>{setMode(v);setSelected(null);}}>{v}</Button>)}</nav><CaptureQueue key={mode} scope={scope} mode={mode} select={setSelected}/>{selected&&<CaptureDetail key={selected} scope={scope} id={selected} disabled={disabled} onSaved={refresh}/>}</div>;
}
export default function FieldCaptureWorkspace({scope,disabled}:{scope:Scope;disabled:boolean}){const [open,setOpen]=useState(false);return <Card className="p-3 space-y-3"><div className="flex justify-between gap-2"><h2 className="font-semibold">Field capture and commitments</h2><Button variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Close":"Open"}</Button></div>{open&&<CaptureView scope={scope} disabled={disabled}/>}</Card>;}
