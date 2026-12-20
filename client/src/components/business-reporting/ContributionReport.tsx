import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {loadContributions,reportSession} from "@/lib/business-reporting-api";
import {reportCsv,saveReportCsv} from "@/lib/business-reporting-csv";
import {Money,Paging,ReportError} from "./ReportControls";
import type {Scope} from "@/lib/business-reporting-contract";
export function ContributionReport({scope,month}:{scope:Scope;month:string}){
 const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["business-reports",scope.companyId,scope.actorId,month,"contributions",offset],queryFn:()=>loadContributions(scope,month,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{reportSession(scope);current=true;}catch{}
 const p=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 function download(){if(!p)return;reportSession(scope);saveReportCsv(reportCsv(["job_id","title","currency","sold_ex_tax_cents","estimated_cents","actual_cents","variance_cents","gross_contribution_cents"],p.rows.map(r=>[r.id,r.title,r.currency,r.soldExTax,r.estimatedTotal,r.actualTotal,r.variance,r.grossContribution])),"job-contribution-"+month+"-page-"+String(offset/50+1)+".csv");}
 return <section className="space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="text-lg font-semibold">Completed-job contribution</h2><Button variant="outline" disabled={!p} onClick={download}>Export this page</Button></div><p className="text-sm">Current owner-entered cost evidence for completed jobs, not accounting net profit. Missing costs remain unknown; paged rows are not a complete company total.</p>
 <ReportError error={q.error} onRetry={()=>void q.refetch()}/>{q.isFetching&&<p role="status">Checking evidence…</p>}<Paging offset={offset} setOffset={setOffset} hasMore={p?.hasMore??false} busy={q.isFetching}/>
 {p?.rows.map(r=><Card key={r.id} className="space-y-2 p-4"><h3 className="break-words font-semibold">{r.title}</h3><p className="break-all text-xs">{r.id}</p><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{([["Sold ex tax",r.soldExTax],["Estimated cost",r.estimatedTotal],["Actual cost",r.actualTotal],["Cost variance",r.variance],["Gross contribution",r.grossContribution]] as const).map(([label,v])=><div key={label}><p className="text-xs">{label}</p><Money value={v} currency={r.currency}/></div>)}</div>{(r.billingReconciliationRequired||r.costReconciliationRequired)&&<p role="alert">Evidence reconciliation required.</p>}</Card>)}{p?.rows.length===0&&<p>No completed jobs on this page.</p>}</section>;
}
