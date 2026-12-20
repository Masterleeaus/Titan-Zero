import type {FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {issue,severities,statuses,type Issue,type Scope} from "@/lib/site-history-contract";
import {useSiteWrite} from "@/lib/site-history-hooks";
import {Field,SelectField,value,SaveNotice} from "./SiteControls";
export function IssueReview({scope,row}:{scope:Scope;row:Issue}){
 const w=useSiteWrite(scope),choices=row.status==="resolved"?["open"]:statuses;
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(w.blocked)return;const f=new FormData(e.currentTarget);await w.run("PATCH","/issues/"+row.id,issue,row.id,{eventId:crypto.randomUUID(),status:value(f,"status"),severity:value(f,"severity"),reason:value(f,"reason"),revision:row.revision});}
 return <form onSubmit={submit} className="grid gap-2"><fieldset disabled={w.blocked} className="grid gap-2"><SelectField name="status" label="Reviewed status" values={choices} defaultValue={row.status==="resolved"?"open":row.status}/><SelectField name="severity" label="Reviewed severity" values={severities} defaultValue={row.severity}/><Field name="reason" label="Review evidence / reason" max={2000} multiline/><Button type="submit" variant="outline">Record review</Button></fieldset><SaveNotice error={w.error}/></form>;
}
