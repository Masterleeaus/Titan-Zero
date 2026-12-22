import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
export function Text({label,value,change,max=200}:{label:string;value:string;change:(v:string)=>void;max?:number}){return <Label className="grid gap-1">{label}<Input value={value} maxLength={max} onChange={e=>change(e.target.value)}/></Label>;}
export function Select<T extends string>({label,value,choices,change}:{label:string;value:T;choices:readonly T[];change:(v:T)=>void}){return <Label className="grid gap-1">{label}<select className="h-10 rounded border bg-background px-2" value={value} onChange={e=>change(e.target.value as T)}>{choices.map(v=><option key={v} value={v}>{v.replaceAll("_"," ")}</option>)}</select></Label>;}
export function PageBar({offset,setOffset,more,busy}:{offset:number;setOffset:(n:number)=>void;more:boolean;busy:boolean}){return <div className="flex gap-2"><Button variant="outline" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-30))}>Previous</Button><Button variant="outline" disabled={busy||!more||offset>=100000} onClick={()=>setOffset(Math.min(100000,offset+30))}>Next</Button></div>;}
