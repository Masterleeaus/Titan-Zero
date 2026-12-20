import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {Label} from "@/components/ui/label";
export function Field({name,label,max=200,multiline=false,required=true,defaultValue}:{name:string;label:string;max?:number;multiline?:boolean;required?:boolean;defaultValue?:string}){return <Label className="grid gap-1">{label}{multiline?<Textarea name={name} maxLength={max} required={required} defaultValue={defaultValue}/>:<Input name={name} maxLength={max} required={required} defaultValue={defaultValue}/>}</Label>;}
export function SelectField({name,label,values,defaultValue}:{name:string;label:string;values:readonly string[];defaultValue?:string}){return <Label className="grid gap-1">{label}<select name={name} defaultValue={defaultValue??values[0]} className="h-10 rounded border bg-background px-2">{values.map(v=><option value={v} key={v}>{v.replaceAll("_"," ")}</option>)}</select></Label>;}
export function value(f:FormData,n:string){return String(f.get(n)??"").trim();}
export function PageBar({offset,setOffset,hasMore,busy}:{offset:number;setOffset:(n:number)=>void;hasMore:boolean;busy:boolean}){return <div className="flex gap-2"><Button type="button" variant="outline" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-30))}>Previous</Button><Button type="button" variant="outline" disabled={busy||!hasMore||offset>=100000} onClick={()=>setOffset(Math.min(100000,offset+30))}>Next</Button></div>;}
export function LoadNotice({error,busy,empty}:{error:unknown;busy:boolean;empty:boolean}){return <>{busy&&<p role="status">Checking site records…</p>}{!!error&&<p role="alert">Site records could not be verified.</p>}{empty&&<p className="text-sm text-muted-foreground">No records on this page.</p>}</>;}
export function SaveNotice({error}:{error:string}){return error?<p role="alert" className="text-sm">{error}</p>:null;}
export function formatDate(s:string|null){return s?new Date(s).toLocaleString():"Not recorded";}
