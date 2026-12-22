import {useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Textarea} from "@/components/ui/textarea";
import {Input} from "@/components/ui/input";
import {Card} from "@/components/ui/card";
import {isCaptureValidationRejection,saveNote} from "@/lib/field-capture-api";
import {useCaptureRetry} from "@/lib/field-capture-retry";
import type {Scope,CaptureInput} from "@/lib/field-capture-contract";
import {RetryNotice} from "./CaptureControls";
export function CaptureForm({scope,disabled,onSaved}:{scope:Scope;disabled:boolean;onSaved:()=>void}){
 const [source,setSource]=useState<CaptureInput["source"]>("manual_note"),[originalText,setText]=useState(""),[visit,setVisit]=useState(""),[consent,setConsent]=useState(false);
 const r=useCaptureRetry<CaptureInput>(body=>saveNote(scope,body),()=>{setText("");setVisit("");setConsent(false);onSaved();},isCaptureValidationRejection);
 function submit(e:FormEvent){e.preventDefault();if(disabled||r.uncertain||r.refreshFailed||!consent||!originalText.trim())return;void r.submit({id:crypto.randomUUID(),source,originalText,visitId:visit.trim()||null,consentConfirmed:true});}
 return <Card className="p-3"><form className="grid gap-2" onSubmit={submit}><fieldset className="grid gap-2" disabled={disabled||r.busy||r.uncertain||r.refreshFailed}><h3 className="font-semibold">Capture internal evidence</h3><label className="grid gap-1">Source<select value={source} onChange={e=>setSource(e.target.value as CaptureInput["source"])} className="rounded border bg-background p-2"><option value="manual_note">Manual note</option><option value="manual_transcript">Manually supplied transcript</option></select></label><label className="grid gap-1">Original text<Textarea maxLength={6000} value={originalText} onChange={e=>setText(e.target.value)}/></label><label className="grid gap-1">Related visit ID (optional)<Input value={visit} maxLength={36} onChange={e=>setVisit(e.target.value)}/></label><p className="text-xs">Record only relevant evidence. Do not include credentials, access codes or unrelated sensitive information. No microphone or photo access.</p><label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I have authority and any required consent to record this evidence.</label><Button type="submit" disabled={!consent||!originalText.trim()}>Save original</Button></fieldset>{r.rejected&&<p role="alert">Capture was not saved. Check the original text and optional visit ID, then try again.</p>}{r.refreshFailed&&<p role="alert">Save confirmed, but the view could not refresh. Reopen the workspace or refresh the page before making another change. Do not resend the saved request.</p>}<RetryNotice uncertain={r.uncertain} busy={r.busy||disabled} retry={()=>void r.submit()}/></form></Card>;
}
