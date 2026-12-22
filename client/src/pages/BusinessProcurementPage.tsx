import { useState } from "react";
import { useWorkspaceNavigation } from "@/hooks/useWorkspaceNavigation";
import { Button } from "@/components/ui/button";
import { StockPanel } from "@/components/procurement/StockPanel";
import { JobMaterialsPanel } from "@/components/procurement/JobMaterialsPanel";
import { PurchaseOrdersPanel } from "@/components/procurement/PurchaseOrdersPanel";
import { SupplierBillsPanel } from "@/components/procurement/SupplierBillsPanel";
import { useProcurementWrite } from "@/lib/use-procurement";
import type { Scope } from "@/lib/procurement-contract";
const panels={stock:StockPanel,jobs:JobMaterialsPanel,orders:PurchaseOrdersPanel,bills:SupplierBillsPanel};
const labels={stock:"Stock",jobs:"Job materials",orders:"Purchase orders",bills:"Supplier bills"};
function ProcurementWorkspace({scope}:{scope:Scope}){
 const [selected,setSelected]=useState<keyof typeof panels>("stock");
 const Panel=panels[selected];
 const write=useProcurementWrite(scope);
 return <div className="space-y-5">
  <header><h1 className="text-2xl font-semibold">Materials and procurement</h1><p className="text-muted-foreground">Stock records, job buy lists and internal purchase review.</p></header>
  <nav aria-label="Procurement sections" className="flex flex-wrap gap-2">
   {(Object.keys(panels) as (keyof typeof panels)[]).map(key=><Button key={key} type="button" variant={selected===key?"default":"outline"} aria-pressed={selected===key} disabled={write.busy} onClick={()=>setSelected(key)}>{labels[key]}</Button>)}
  </nav>
  <Panel key={selected} scope={scope} write={write}/>
 </div>;
}
export default function BusinessProcurementPage(){
 const workspace=useWorkspaceNavigation();
 if(import.meta.env.VITE_PROCUREMENT_ENABLED!=="true")return <p role="alert">Procurement is not enabled.</p>;
 if(!workspace.manager||!workspace.companyId||!workspace.actorId)return <p role="alert">Verified company owner or administrator access is required.</p>;
 return <ProcurementWorkspace key={workspace.companyId+":"+workspace.actorId} scope={{companyId:workspace.companyId,actorId:workspace.actorId}}/>;
}
