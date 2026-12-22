import {Textarea} from "@/components/ui/textarea";
import {useState} from "react";
import {lines} from "@/lib/cleaning-scope-draft";
export function ScopeText({label,initial,change}:{label:string;initial:string[];change:(a:string[])=>void}){
 const [text,setText]=useState(initial.join("\n"));return <label className="grid gap-1">{label} (one per line)<Textarea value={text} maxLength={10000} onChange={e=>{setText(e.target.value);change(lines(e.target.value));}}/></label>;
}
