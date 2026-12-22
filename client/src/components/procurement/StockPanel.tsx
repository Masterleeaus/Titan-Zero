import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { stockRow,type Scope } from "@/lib/procurement-contract";
import { useProcurementPage,type ProcurementWrite } from "@/lib/use-procurement";
import { field,optional } from "@/lib/procurement-api";
import { PageControls,SaveNotice,readable } from "./PageControls";
export function StockPanel({scope,write}:{scope:Scope;write:ProcurementWrite}){
 const page=useProcurementPage(scope,"/inventory",stockRow);
 async function create(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!page.ready||write.blocked)return;const form=e.currentTarget,d=new FormData(form),id=crypto.randomUUID();
  if(await write.run("POST","/inventory",{id,name:field(d,"name"),sku:optional(d,"sku"),unitLabel:field(d,"unit"),storeSection:optional(d,"section"),quantity:field(d,"quantity"),reorderLevel:field(d,"threshold")},id))form.reset();
 }
 return <section className="space-y-4">
  <h2 className="text-lg font-semibold">Consumable catalogue and stock counts</h2>
  <p className="text-sm text-muted-foreground">Recorded quantities only. Replenishment is a review suggestion, not an order or a reservation.</p>
  <PageControls {...page} error={page.query.error} reload={()=>void page.query.refetch()} disabled={write.busy}/>
  <SaveNotice {...write}/>
  <Card className="p-4"><form className="space-y-3" onSubmit={e=>void create(e)}>
   <fieldset disabled={!page.ready||write.blocked} className="grid gap-3 sm:grid-cols-2">
    <Label>Material name<Input name="name" required maxLength={200}/></Label><Label>SKU (optional)<Input name="sku" maxLength={100}/></Label>
    <Label>Unit<Input name="unit" required maxLength={50} placeholder="each, L, pack"/></Label><Label>Store section<Input name="section" maxLength={100}/></Label>
    <Label>Count<Input name="quantity" type="number" step="0.001" min="0" max="999999999.999" defaultValue="0" required/></Label>
    <Label>Reorder threshold<Input name="threshold" type="number" step="0.001" min="0" max="999999999.999" defaultValue="0" required/></Label>
    <Button type="submit">Add stock record</Button>
   </fieldset>
  </form></Card>
  {page.ready&&!page.rows.length&&<p>No matching stock records.</p>}
  {page.rows.map(row=><Card key={row.id+":"+row.revision} className="space-y-3 p-4">
   <h3 className="font-semibold break-words">{row.name}</h3>
   <p className="text-sm">{row.quantity} {row.unitLabel??"unit unconfirmed"} · threshold {row.reorderLevel}</p>
   <p className="text-sm">{readable(row.reorder.status)} · shortfall to threshold: {row.reorder.shortfallToThreshold}</p>
   {row.sku&&<p className="text-sm break-words">SKU: {row.sku}</p>}{row.storeSection&&<p className="text-sm">Section: {row.storeSection}</p>}
   <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(!page.ready||write.blocked)return;void write.run("PATCH","/inventory/"+row.id,{quantity:field(new FormData(e.currentTarget),"count"),revision:row.revision},row.id);}}>
    <Label>New physical count<Input name="count" type="number" min="0" max="999999999.999" step="0.001" defaultValue={row.quantity} required disabled={write.blocked}/></Label>
    <Button type="submit" disabled={write.blocked||!page.ready} variant="outline">Record count</Button>
   </form>
  </Card>)}
 </section>;
}
