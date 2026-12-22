import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import type {Question,Answers} from "@/lib/job-intake-contract";
export function AnswerField({question:q,value,change}:{question:Question;value:Answers[string];change:(v:Answers[string])=>void}){
 return <label className="grid gap-1 text-sm">{q.label}{q.required?" (required)":""}{q.type==="text"?<Textarea value={typeof value==="string"?value:""} maxLength={1000} onChange={e=>change(e.target.value.trim()?e.target.value:null)}/>:q.type==="integer"?<Input type="number" step={1} min={0} max={1000000} value={value===null?"":Number(value)} onChange={e=>change(e.target.value===""?null:Number(e.target.value))}/>:<select value={value===null?"":String(value)} onChange={e=>change(e.target.value===""?null:q.type==="boolean"?e.target.value==="true":e.target.value)} className="rounded border bg-background p-2"><option value="">Not recorded</option>{(q.type==="boolean"?["true","false"]:q.options).map(x=><option key={x} value={x}>{q.type==="boolean"?(x==="true"?"Yes":"No"):x}</option>)}</select>}</label>;
}
