import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { orderRow,type Scope } from "@/lib/procurement-contract";
import { useProcurementPage,type ProcurementWrite } from "@/lib/use-procurement";
import { field,optional } from "@/lib/procurement-api";
import { PageControls,SaveNotice,readable } from "./PageControls";
export function PurchaseOrdersPanel({scope,write}:{scope:Scope;write:ProcurementWrite}){
 const page=useProcurementPage(scope,"/purchase-orders",orderRow);
 async function add(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!page.ready||write.blocked)return;const form=e.currentTarget,d=new FormData(form),id=crypto.randomUUID();
  if(await write.run("POST","/purchase-orders",{id,supplierName:field(d,"supplier"),notes:optional(d,"notes")},id))form.reset();
 }
 return <section className="space-y-4">
  <h2 className="text-lg font-semibold">Purchase-order drafts</h2>
  <p className="text-sm text-muted-foreground">Prepare or cancel internal drafts. No supplier communication, committed amount, automatic order or payment.</p>
  <PageControls {...page} error={page.query.error} reload={()=>void page.query.refetch()} disabled={write.busy}/>
  <SaveNotice {...write}/>
  <Card className="p-4"><form onSubmit={e=>void add(e)}><fieldset disabled={!page.ready||write.blocked} className="space-y-3">
   <Label>Supplier<Input name="supplier" maxLength={200} required/></Label><Label>Internal reference or note<Input name="notes" maxLength={1000}/></Label><Button type="submit">Create internal draft</Button>
  </fieldset></form></Card>
  {page.ready&&!page.rows.length&&<p>No matching purchase records.</p>}
  {page.rows.map(row=><Card key={row.id+":"+row.revision} className="space-y-2 p-4">
   <h3 className="font-medium break-words">{row.supplierName}</h3><p className="text-sm">Recorded status: {readable(row.status)}</p>
   <p className="text-sm">Recorded minor units: {row.totalCents} (currency unverified)</p>{row.notes&&<p className="text-sm break-words">{row.notes}</p>}
   {row.status==="draft"&&<Button variant="outline" disabled={write.blocked||!page.ready} onClick={()=>void write.run("PATCH","/purchase-orders/"+row.id,{revision:row.revision},row.id)}>Cancel draft</Button>}
  </Card>)}
 </section>;
}
