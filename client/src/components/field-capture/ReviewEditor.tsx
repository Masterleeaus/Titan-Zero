import {useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {saveReview} from "@/lib/field-capture-api";
import {useCaptureRetry} from "@/lib/field-capture-retry";
import type {Scope,Item,Action,ReviewInput} from "@/lib/field-capture-contract";
import {CandidateExcerpts} from "./CandidateExcerpts";
import {RetryNotice} from "./CaptureControls";
export function ReviewEditor({scope,row,disabled,onSaved}:{scope:Scope;row:Item;disabled:boolean;onSaved:()=>void}){
 const available:Action[]=row.status.state==="pending"?["confirm","dismiss","snooze"]:row.status.state==="snoozed"?["confirm","dismiss"]:row.status.state==="confirmed"?["revise","resolve"]:[];
 const [action,setAction]=useState<Action>(available[0]??"dismiss"),[title,setTitle]=useState(row.review?.title??""),[due,setDue]=useState(row.review?.dueAt??""),[reason,setReason]=useState("");
 const retry=useCaptureRetry<ReviewInput>(body=>saveReview(scope,row.id,body),onSaved);
 const withTitle=action==="confirm"||action==="revise";
 function submit(e:FormEvent){e.preventDefault();if(disabled||retry.uncertain||retry.refreshFailed||!reason.trim()||withTitle&&!title.trim())return;void retry.submit({id:crypto.randomUUID(),expectedVersion:row.status.version,action,reason,title:withTitle?title.trim():null,dueAt:withTitle&&due.trim()?due.trim():null});}
 if(!available.length)return <p className="text-sm">Review closed. Original and history retained.</p>;
 return <form className="grid gap-2" onSubmit={submit}><fieldset className="grid gap-2" disabled={disabled||retry.busy||retry.uncertain||retry.refreshFailed}><label className="grid gap-1">Review action<select value={action} onChange={e=>setAction(e.target.value as Action)} className="rounded border bg-background p-2">{available.map(a=><option key={a} value={a}>{a}</option>)}</select></label>{withTitle&&<><CandidateExcerpts row={row} select={setTitle}/><label className="grid gap-1">Reviewed commitment title<Input value={title} maxLength={500} onChange={e=>setTitle(e.target.value)}/></label><label className="grid gap-1">Due timestamp (optional, explicit timezone)<Input value={due} onChange={e=>setDue(e.target.value)} placeholder="2027-01-01T10:00:00+11:00"/></label></>}<label className="grid gap-1">Review reason / completion evidence<Textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)}/></label><p className="text-xs">Snooze once for 24 hours. Confirming records an internal commitment only; no message, payment, booking or task is automatically performed.</p><Button type="submit" disabled={!reason.trim()||withTitle&&!title.trim()}>Record review</Button></fieldset>{retry.refreshFailed&&<p role="alert">Save confirmed, but the view could not refresh. Reopen the workspace or refresh the page before making another change. Do not resend the saved request.</p>}<RetryNotice uncertain={retry.uncertain} busy={retry.busy||disabled} retry={()=>void retry.submit()}/></form>;
}
