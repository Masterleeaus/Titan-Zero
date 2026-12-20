import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Button} from "@/components/ui/button";
import {loadMonthly,reportSession} from "@/lib/business-reporting-api";
import type {Scope} from "@/lib/business-reporting-contract";
import {FinancialReport} from "./FinancialReport";
import {AgeingReport} from "./AgeingReport";
import {OperationsReport} from "./OperationsReport";
import {StaffReport} from "./StaffReport";
import {ContributionReport} from "./ContributionReport";
import {ReceiptReport} from "./ReceiptReport";
import {ReportError} from "./ReportControls";
const tabs=["Overview","Job contribution","Receipt evidence"] as const;
export default function NativeBusinessReports({scope}:{scope:Scope}){
 const [month,setMonth]=useState(()=>new Date().toISOString().slice(0,7)),[tab,setTab]=useState<typeof tabs[number]>("Overview");
 const valid=/^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/.test(month);
 const q=useQuery({queryKey:["business-reports",scope.companyId,scope.actorId,month,"monthly"],queryFn:()=>loadMonthly(scope,month),enabled:valid&&tab==="Overview",retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{reportSession(scope);current=true;}catch{}
 const report=current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined;
 return <main className="space-y-5"><header><h1 className="text-2xl font-semibold">Business reports</h1><p className="text-sm text-muted-foreground">Read-only monthly operational and financial review. No AI, accounting posting or period-close action.</p></header>
 <Label className="grid gap-1 max-w-xs">Month (UTC)<Input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></Label>
 <nav aria-label="Business report sections" className="flex flex-wrap gap-2">{tabs.map(t=><Button key={t} variant={tab===t?"default":"outline"} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</Button>)}</nav>
 {!current&&<p role="alert">Company session changed. Reload before viewing reports.</p>}{!valid&&<p role="alert">Select a valid month.</p>}
 {valid&&current&&tab==="Overview"&&<><ReportError error={q.error} onRetry={()=>void q.refetch()}/>{q.isFetching&&<p role="status">Checking canonical business records…</p>}{report&&<><p className="text-xs">Observed {report.observedAt}. Period {report.period.start.slice(0,10)} to {report.period.end.slice(0,10)} (exclusive).</p><FinancialReport report={report} scope={scope}/><AgeingReport report={report}/><OperationsReport report={report}/><StaffReport report={report}/></>}</>}
 {valid&&current&&tab==="Job contribution"&&<ContributionReport key={month} scope={scope} month={month}/>}
 {valid&&current&&tab==="Receipt evidence"&&<ReceiptReport key={month} scope={scope} month={month}/>}</main>;
}
