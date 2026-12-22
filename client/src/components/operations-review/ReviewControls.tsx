import {Button} from "@/components/ui/button";
import {pageNavigation} from "@/lib/operations-review-pagination";
export function PageBar({offset,setOffset,more,busy}:{offset:number;setOffset:(n:number)=>void;more:boolean;busy:boolean}){
 const {previous,next,limited}=pageNavigation(offset,more);
 return <div className="flex flex-wrap items-center gap-2">
  <Button type="button" variant="outline" disabled={busy||previous===null} onClick={()=>{if(previous!==null)setOffset(previous);}}>Previous</Button>
  <Button type="button" variant="outline" disabled={busy||next===null} onClick={()=>{if(next!==null)setOffset(next);}}>Next</Button>
  {limited&&<p role="status" className="text-sm text-muted-foreground">More records exist beyond the review limit.</p>}
 </div>;
}
export function ReadState({busy,error,retry}:{busy:boolean;error:boolean;retry:()=>void}){return <>{busy&&<p role="status" className="text-sm">Checking current business records…</p>}{error&&<div className="space-y-2"><p role="alert">Records unavailable. No current result can be verified.</p><Button type="button" variant="outline" onClick={retry}>Retry</Button></div>}</>;}
export function ObservationTime({at}:{at:string}){return <p className="text-xs text-muted-foreground">Observed {new Date(at).toLocaleString()}. Recheck the source record before acting.</p>;}
