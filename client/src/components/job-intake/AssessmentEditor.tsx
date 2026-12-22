import {useRef,useState,type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {saveAssessment} from "@/lib/job-intake-api";
import {visibleAnswers} from "@/lib/job-intake-form";
import type {Scope,Template,Assessment,Answers,Decision} from "@/lib/job-intake-contract";
import {AnswerField} from "./AnswerField";
import {MissingAnswers} from "./MissingAnswers";
import {DecisionEditor} from "./DecisionEditor";
export function AssessmentEditor({scope,template,previous,disabled,onSaved}:{scope:Scope;template:Template;previous:Assessment|null;disabled:boolean;onSaved:()=>void}){
 const [answers,setAnswers]=useState<Answers>(()=>previous?.templateRevisionId===template.id?previous.answers:{}),[decision,setDecision]=useState<Decision>("pending"),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[uncertain,setUncertain]=useState(false);const lock=useRef(false),pending=useRef<Parameters<typeof saveAssessment>[1]|null>(null);
 const evaluated=visibleAnswers(template.config.questions,answers),complete=evaluated.missing.length===0;
 async function save(e?:FormEvent){e?.preventDefault();if(disabled||lock.current||(!pending.current&&(!reason.trim()||decision==="approved"&&!complete)))return;if(!pending.current)pending.current={id:crypto.randomUUID(),templateRevisionId:template.id,expectedVersion:previous?.version??0,answers:evaluated.answers,decision,reason:reason.trim()};lock.current=true;setBusy(true);setError("");try{await saveAssessment(scope,pending.current);onSaved();}catch{setUncertain(true);setError("Save not confirmed. Retry the identical assessment or reload and inspect history.");}finally{lock.current=false;setBusy(false);}}
 return <Card className="p-3"><form className="grid gap-3" onSubmit={save}><fieldset className="grid gap-3" disabled={disabled||busy||uncertain}><h3 className="font-semibold">{template.config.name} · v{template.version}</h3><p className="text-sm">{template.config.description}</p><p className="text-xs">Record only necessary site requirements; do not enter passwords, access codes or unrelated personal data.</p>{evaluated.visible.map(q=><AnswerField key={q.id} question={q} value={evaluated.answers[q.id]??null} change={v=>{setAnswers(a=>visibleAnswers(template.config.questions,{...a,[q.id]:v}).answers);setDecision("pending");}}/>)}<MissingAnswers questions={evaluated.missing}/><DecisionEditor decision={decision} setDecision={setDecision} reason={reason} setReason={setReason} complete={complete}/><Button type="submit" disabled={!reason.trim()||decision==="approved"&&!complete}>Record reviewed intake</Button></fieldset>{error&&<p role="alert">{error}</p>}{uncertain&&<Button type="button" disabled={disabled||busy} onClick={()=>void save()}>Retry exact assessment</Button>}</form></Card>;
}
