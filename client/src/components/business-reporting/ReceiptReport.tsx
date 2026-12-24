import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {loadReceipts,reportSession} from "@/lib/business-reporting-api";
import {reportCsv,saveReportCsv} from "@/lib/business-reporting-csv";
import {Money,Paging,ReportError} from "./ReportControls";
import type {Scope} from "@/lib/business-reporting-contract";
export function ReceiptReport({scope,month}:{scope:Scope;month:string}){
 const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["business-reports",scope.companyId,scope.actorId,month,"receipts",offset],queryFn:()=>loadReceipts(scope,month,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{reportSession(scope);current=true;}catch{}
 const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 function download(){if(!p)return;reportSession(scope);saveReportCsv(reportCsv(["receipt_id","invoice_id","currency","amount_cents","method","recorded_at","invoice_status","reversed","reconciliation_required","settlement_verified"],p.rows.map(r=>[r.id,r.invoiceId,r.currency,r.amountCents,r.method,r.recordedAt,r.invoiceStatus,String(r.reversed===true),String(r.reconciliationRequired),"false"])),"receipt-evidence-"+month+"-page-"+String(offset/50+1)+".csv");}
 return <section className="space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="text-lg font-semibold">Recorded receipt evidence</h2><Button variant="outline" disabled={!p} onClick={download}>Export this page</Button></div><p className="text-sm">Authorized receipt records only; no bank account details or customer contact data. Not proof of settlement and not a period close.</p><ReportError error={q.error} onRetry={()=>void q.refetch()}/><Paging offset={offset} setOffset={setOffset} hasMore={p?.hasMore??false} busy={q.isFetching}/>
 {p?.rows.map(r=><Card key={r.id} className="p-3"><p className="font-semibold"><Money value={r.amountCents} currency={r.currency}/> · {r.method}</p><p>{r.recordedAt} · {r.invoiceStatus}</p><p className="break-all text-xs">Receipt {r.id} · Invoice {r.invoiceId}</p>{r.reversed&&<p className="font-medium">Reversed: this receipt no longer counts toward the invoice balance.</p>}{r.reconciliationRequired&&<p role="alert">Reconciliation required.</p>}</Card>)}{p?.rows.length===0&&<p>No receipts on this page.</p>}</section>;
}
