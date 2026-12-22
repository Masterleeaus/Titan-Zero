import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
type Props={search:string;setSearch:(v:string)=>void;offset:number;setOffset:(v:number)=>void;hasMore:boolean;ready:boolean;error:unknown;reload:()=>void;disabled?:boolean};
export function PageControls(p:Props){
 return <div className="space-y-2">
  <Label className="grid gap-2">Search<Input value={p.search} onChange={e=>p.setSearch(e.target.value)} maxLength={100} disabled={p.disabled}/></Label>
  {p.error?<p role="alert">Records could not be verified. No stale records are shown.</p>:!p.ready?<p role="status">Checking records…</p>:null}
  <div className="flex flex-wrap gap-2">
   <Button variant="outline" type="button" onClick={p.reload} disabled={p.disabled}>Refresh</Button>
   <Button variant="outline" type="button" onClick={()=>p.setOffset(Math.max(0,p.offset-50))} disabled={p.disabled||!p.ready||p.offset===0}>Previous</Button>
   <Button variant="outline" type="button" onClick={()=>p.setOffset(p.offset+50)} disabled={p.disabled||!p.ready||!p.hasMore||p.offset>=100000}>Next</Button>
  </div>
  {p.ready&&p.hasMore&&<p className="text-xs text-muted-foreground">More records exist. This is not a complete inventory or ledger.</p>}
 </div>;
}
export function SaveNotice({error,uncertain}:{error:string;uncertain:boolean}){
 return <>{error&&<p role="alert">{error}</p>}{uncertain&&<p className="text-sm">Check the record list, then reload this workspace to re-enable changes. Do not repeat an unconfirmed purchase or bill.</p>}</>;
}
export const readable=(value:string)=>value.replaceAll("_"," ");
