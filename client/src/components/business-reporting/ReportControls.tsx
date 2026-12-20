import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
export function Money({value,currency}:{value:number|null;currency:string|null}){
 return <span>{value===null||!currency?"Unknown":new Intl.NumberFormat(undefined,{style:"currency",currency}).format(value/100)}</span>;
}
export function ReportError({error,onRetry}:{error:unknown;onRetry:()=>void}){return error?<Card className="space-y-2 p-3"><p role="alert">Could not verify this report. No missing amount is assumed to be zero.</p><Button variant="outline" onClick={onRetry}>Retry</Button></Card>:null;}
export function Paging({offset,hasMore,busy,setOffset}:{offset:number;hasMore:boolean;busy:boolean;setOffset:(n:number)=>void}){return <div className="flex gap-2"><Button variant="outline" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>Previous</Button><Button variant="outline" disabled={busy||!hasMore||offset>=100000} onClick={()=>setOffset(offset+50)}>Next</Button><span className="text-sm self-center">Page {offset/50+1}</span></div>;}
