import {monthRange,reportPage} from './period.mjs';
import {requireId,scopedResult,isId,isCurrency,observedAt} from './integrity.mjs';
// Bounded evidence export; never expose idempotency keys, account details or customer PII.
// A reversed receipt (#1115) stays listed and is marked reversed; it is not money received.
export async function readReceiptEvidence(client,co,month,input={}){
 requireId(co);const period=monthRange(month),{offset,limit}=reportPage(input);
 const result=await client.query(`SELECT p.id,p.company_id AS "companyId",p.invoice_id AS "invoiceId",p.currency,p.amount_cents AS "amountCents",p.method,p.recorded_at AS "recordedAt",i.status AS "invoiceStatus",i.currency AS "invoiceCurrency",(v.id IS NOT NULL) AS reversed
 FROM public.service_invoice_payments p JOIN public.service_invoices i ON i.company_id=p.company_id AND i.id=p.invoice_id
 LEFT JOIN public.service_invoice_payment_reversals v ON v.company_id=p.company_id AND v.invoice_id=p.invoice_id AND v.payment_id=p.id
 WHERE p.company_id=$1 AND p.company_id=nullif(current_setting('app.company_id',true),'')::uuid AND p.recorded_at >= $2::timestamptz AND p.recorded_at < $3::timestamptz ORDER BY p.recorded_at,p.id LIMIT $4 OFFSET $5`,[co,period.start,period.end,limit+1,offset]);
 scopedResult(result.rows,co,limit);
 const rows=result.rows.slice(0,limit).map(row=>{
  if(!isId(row.invoiceId)||!isCurrency(row.currency)||!Number.isSafeInteger(row.amountCents)||row.amountCents<=0||!['cash','payid','bank_transfer','card','other'].includes(row.method))throw Error('Invalid recorded receipt');
  return {id:row.id,companyId:co,invoiceId:row.invoiceId,currency:row.currency,amountCents:row.amountCents,method:row.method,recordedAt:observedAt(row.recordedAt),invoiceStatus:row.invoiceStatus,reversed:row.reversed===true,reconciliationRequired:row.currency!==row.invoiceCurrency||['draft','void'].includes(row.invoiceStatus),settlementVerified:false};
 });
 return {companyId:co,period,offset,limit,hasMore:result.rows.length>limit,rows,basis:'recorded_receipt_evidence_only'};
}
