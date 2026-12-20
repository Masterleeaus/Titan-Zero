import {Card} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Money} from "./ReportControls";
import {reportCsv,saveReportCsv} from "@/lib/business-reporting-csv";
import {reportSession} from "@/lib/business-reporting-api";
import type {Monthly,Scope} from "@/lib/business-reporting-contract";
export function FinancialReport({report,scope}:{report:Monthly;scope:Scope}){
 function exportSummary(){reportSession(scope);saveReportCsv(reportCsv(["month","observed_at","currency","issued_count","issued_ex_tax_cents","issued_gross_cents","current_cohort_paid_cents","recorded_receipt_count","recorded_receipt_cents","current_outstanding_cents","invalid_invoice_count","invalid_receipt_count"],report.financial.map(r=>[report.period.month,report.observedAt,r.currency,r.issuedCount,r.issuedExTaxCents,r.issuedGrossCents,r.cohortPaidGrossCents,r.recordedReceiptCount,r.recordedReceiptGrossCents,r.outstandingGrossCents,r.invalidInvoiceCount,r.invalidReceiptCount])),"business-report-"+report.period.month+".csv");}
 return <section className="space-y-3"><div className="flex flex-wrap justify-between gap-2"><h2 className="text-lg font-semibold">Financial review</h2><Button variant="outline" onClick={exportSummary}>Export summary CSV</Button></div><p className="text-sm text-muted-foreground">Issued invoice cohort and receipts recorded in the selected UTC month; ageing and paid balance are current observations, not historical period-close balances. Receipt records are not bank settlement proof.</p>
 {report.financial.length===0&&<p>No matching currency groups.</p>}
 {report.financial.map(r=><Card key={r.currency} className="grid gap-3 p-4"><h3 className="font-semibold">{r.currency}</h3><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
 {([["Issued ex tax",r.issuedExTaxCents],["Issued gross",r.issuedGrossCents],["Cohort paid to date",r.cohortPaidGrossCents],["Receipts recorded this month",r.recordedReceiptGrossCents],["Current outstanding",r.outstandingGrossCents]] as const).map(([label,value])=><div key={label}><p className="text-sm text-muted-foreground">{label}</p><p className="text-lg font-semibold"><Money value={value} currency={r.currency}/></p></div>)}</div>
 <p className="text-sm">{r.issuedCount} issued invoices · {r.recordedReceiptCount} recorded receipts</p>{(r.invalidInvoiceCount>0||r.invalidReceiptCount>0)&&<p role="alert">Reconciliation needed: {r.invalidInvoiceCount} invoice and {r.invalidReceiptCount} receipt records; affected totals withheld.</p>}
 </Card>)}</section>;
}
