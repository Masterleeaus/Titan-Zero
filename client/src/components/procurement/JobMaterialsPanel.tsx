import { useState,type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { jobRow,materialRow,type Scope,type JobRow } from "@/lib/procurement-contract";
import { useProcurementPage,type ProcurementWrite } from "@/lib/use-procurement";
import { field,optional } from "@/lib/procurement-api";
import { PageControls,SaveNotice,readable } from "./PageControls";
function BuyList({scope,job,write}:{scope:Scope;job:JobRow;write:ProcurementWrite}){
 const path="/jobs/"+job.id+"/materials",page=useProcurementPage(scope,path,materialRow);
 const closed=job.status==="completed"||job.status==="cancelled";
 // A response from a different job must never be displayed or mutated.
 const valid=page.ready&&page.rows.every(row=>row.jobId===job.id);
 async function add(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!valid||write.blocked||closed)return;const form=e.currentTarget,d=new FormData(form),id=crypto.randomUUID();
  if(await write.run("POST",path,{id,name:field(d,"name"),quantity:field(d,"quantity"),unitLabel:field(d,"unit"),sku:optional(d,"sku"),storeSection:optional(d,"section")},id))form.reset();
 }
 return <div className="space-y-4 border-t pt-4">
  <h3 className="font-semibold break-words">{job.title} — buy list</h3>
  <p className="text-sm text-muted-foreground">The recorded status is a manual field observation. It does not purchase, allocate or deduct stock. Recorded stock is compared with combined demand for the matched stock item across this job. It doesn’t account for other jobs or reserve stock.</p>
  <PageControls {...page} error={page.query.error} reload={()=>void page.query.refetch()} disabled={write.busy}/>
  <SaveNotice {...write}/>
  {page.ready&&!valid&&<p role="alert">Job material response scope mismatch.</p>}
  <Card className="p-4"><form onSubmit={e=>void add(e)}><fieldset disabled={!valid||write.blocked||closed} className="grid gap-3 sm:grid-cols-2">
   <Label>Material<Input name="name" maxLength={200} required/></Label><Label>Quantity<Input name="quantity" type="number" step="0.001" min="0.001" max="999999999.999" defaultValue="1" required/></Label>
   <Label>Unit<Input name="unit" maxLength={50} required/></Label><Label>SKU<Input name="sku" maxLength={100}/></Label>
   <Label>Store section<Input name="section" maxLength={100}/></Label><Button type="submit">Add to buy list</Button>
  </fieldset></form></Card>
  {valid&&!page.rows.length&&<p>No matching buy-list lines.</p>}
  {valid&&page.rows.map(row=><Card key={row.id+":"+row.revision} className="space-y-2 p-4">
   <h4 className="font-medium break-words">{row.name} · {row.quantity} {row.unitLabel??"unit unconfirmed"}</h4>
   <p className="text-sm">Status: {readable(row.status)} · {readable(row.availability.status)}</p>
   {row.availability.available!==null&&<p className="text-sm">Recorded stock {row.availability.available}, job shortfall {row.availability.shortfall}</p>}
   {row.storeSection&&<p className="text-sm">Section: {row.storeSection}</p>}
   <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(!valid||write.blocked||closed)return;void write.run("PATCH",path+"/"+row.id,{status:field(new FormData(e.currentTarget),"status"),revision:row.revision},row.id);}}>
    <Label>Record status<select className="block rounded border bg-background p-2" name="status" defaultValue={row.status} disabled={write.blocked||closed}>
     {["needed","purchased","on_truck","not_needed"].map(s=><option key={s} value={s}>{readable(s)}</option>)}
    </select></Label><Button type="submit" variant="outline" disabled={write.blocked||closed}>Save status</Button>
   </form>
  </Card>)}
 </div>;
}
export function JobMaterialsPanel({scope,write}:{scope:Scope;write:ProcurementWrite}){
 const jobs=useProcurementPage(scope,"/jobs",jobRow),[selected,setSelected]=useState("");
 const job=jobs.rows.find(row=>row.id===selected);
 return <section className="space-y-4">
  <h2 className="text-lg font-semibold">Job materials and store run</h2>
  <PageControls {...jobs} error={jobs.query.error} reload={()=>void jobs.query.refetch()}/>
  <Label>Choose job<select className="block w-full rounded border bg-background p-2" disabled={!jobs.ready} value={job?.id??""} onChange={e=>setSelected(e.target.value)}>
   <option value="">Select a job</option>{jobs.rows.map(j=><option key={j.id} value={j.id}>{j.title} · {readable(j.status)}</option>)}
  </select></Label>
  {job&&<BuyList key={job.id} scope={scope} job={job} write={write}/>}
 </section>;
}
