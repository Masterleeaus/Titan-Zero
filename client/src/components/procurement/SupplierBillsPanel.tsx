import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { billRow,orderRow,type Scope } from "@/lib/procurement-contract";
import { useProcurementPage,type ProcurementWrite } from "@/lib/use-procurement";
import { field,optional } from "@/lib/procurement-api";
import { PageControls,SaveNotice,readable } from "./PageControls";
export function SupplierBillsPanel({scope,write}:{scope:Scope;write:ProcurementWrite}){
 const page=useProcurementPage(scope,"/supplier-bills",billRow),orders=useProcurementPage(scope,"/purchase-orders",orderRow);
 async function add(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!page.ready||write.blocked)return;const form=e.currentTarget,d=new FormData(form),id=crypto.randomUUID(),amount=field(d,"amount"),purchaseOrderId=optional(d,"order");
  if(!/^\d+$/.test(amount)||purchaseOrderId&&!orders.rows.some(row=>row.id===purchaseOrderId&&row.status!=="cancelled"))return;
  if(await write.run("POST","/supplier-bills",{id,supplierName:field(d,"supplier"),billNumber:field(d,"number"),amountCents:Number(amount),dueDate:optional(d,"due"),purchaseOrderId},id))form.reset();
 }
 return <section className="space-y-4">
  <h2 className="text-lg font-semibold">Supplier bill review</h2>
  <p className="text-sm text-muted-foreground">Record a supplier bill for internal review. Amount agreement does not verify currency, settlement or payment; no payment is authorized here.</p>
  <PageControls {...page} error={page.query.error} reload={()=>void page.query.refetch()} disabled={write.busy}/>
  <SaveNotice {...write}/>
  <Card className="p-4"><form onSubmit={e=>void add(e)}><fieldset disabled={!page.ready||write.blocked} className="grid gap-3 sm:grid-cols-2">
   <Label>Supplier<Input name="supplier" required maxLength={200}/></Label><Label>Bill number<Input name="number" required maxLength={100}/></Label>
   <Label>Recorded amount in minor units<Input name="amount" type="number" step="1" min="0" max="2147483647" required/></Label><Label>Due date<Input name="due" type="date"/></Label>
   <Label>Optional linked order (first loaded page)<select name="order" className="block rounded border bg-background p-2 w-full">
    <option value="">No link</option>{orders.rows.filter(row=>row.status!=="cancelled").map(row=><option key={row.id} value={row.id}>{row.supplierName} · {readable(row.status)} · {row.id.slice(0,8)}</option>)}
   </select></Label><Button type="submit">Record bill for review</Button>
  </fieldset></form></Card>
  {page.ready&&!page.rows.length&&<p>No matching bills.</p>}
  {page.rows.map(row=><Card key={row.id} className="space-y-2 p-4">
   <h3 className="font-medium break-words">{row.supplierName} · {row.billNumber??"no recorded number"}</h3>
   <p className="text-sm">Recorded minor units: {row.amountCents} · due {row.dueDate??"not recorded"}</p>
   <p className="text-sm">Recorded status: {readable(row.status)} · {readable(row.review.reason)}</p>
  </Card>)}
 </section>;
}
