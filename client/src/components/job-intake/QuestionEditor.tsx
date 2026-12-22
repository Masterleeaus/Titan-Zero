import {Button} from "@/components/ui/button";
import {Textarea} from "@/components/ui/textarea";
import {types,type Question} from "@/lib/job-intake-contract";
import {Text,Select} from "./IntakeControls";
import {ConditionEditor} from "./ConditionEditor";
export function QuestionEditor({question:q,prior,change,remove}:{question:Question;prior:Question[];change:(v:Question)=>void;remove:()=>void}){
 return <section className="grid gap-2 rounded border p-3"><Text label="Question" value={q.label} max={300} change={label=>change({...q,label})}/><Select label="Answer type" value={q.type} choices={types} change={type=>change({...q,type,options:type==="choice"?["Yes","No"]:[]})}/>{q.type==="choice"&&<label className="grid gap-1">Choices (one per line)<Textarea value={q.options.join("\n")} onChange={e=>change({...q,options:e.target.value.split("\n")})}/></label>}<label><input type="checkbox" checked={q.required} onChange={e=>change({...q,required:e.target.checked})}/> Required when visible</label><ConditionEditor question={q} prior={prior} change={change}/><Button type="button" variant="outline" onClick={remove}>Remove question</Button></section>;
}
