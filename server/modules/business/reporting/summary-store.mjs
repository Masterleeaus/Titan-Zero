import {monthRange} from './period.mjs';
import {requireId,observedAt} from './integrity.mjs';
import {financialProjection} from './financial-projection.mjs';
import {operationsProjection} from './operations-projection.mjs';
// One statement, explicit company predicates and session pin; no names or provider calls.
// Paid fields describe current cohort state. Receipts are ledger records, not bank settlement.
// A reversed receipt (#1115) counts toward neither the paid balance nor the period's receipts.
const sql=`WITH scope AS (
 SELECT nullif(current_setting('app.company_id',true),'')::uuid AS company_id,now() AS at
), invoice_evidence AS (
 SELECT i.*, (i.subtotal_cents::bigint+i.tax_cents::bigint<>i.total_cents::bigint OR i.paid_cents<0 OR i.paid_cents>i.total_cents OR i.paid_cents::bigint<>coalesce(p.amount,0) OR coalesce(p.bad,false) OR
   NOT ((i.status IN ('draft','void','sent') AND i.paid_cents=0) OR (i.status='partial' AND i.paid_cents>0 AND i.paid_cents<i.total_cents) OR (i.status='overdue' AND i.paid_cents<i.total_cents) OR (i.status='paid' AND i.paid_cents=i.total_cents))) AS bad
 FROM public.service_invoices i JOIN scope s ON s.company_id=i.company_id
 LEFT JOIN LATERAL (SELECT sum(r.amount_cents::bigint)-coalesce((SELECT sum(v.amount_cents::bigint) FROM public.service_invoice_payment_reversals v WHERE v.company_id=i.company_id AND v.invoice_id=i.id),0) AS amount,bool_or(r.currency<>i.currency OR r.amount_cents<=0) AS bad FROM public.service_invoice_payments r WHERE r.company_id=i.company_id AND r.invoice_id=i.id) p ON true
 WHERE i.company_id=$1
), invoice_groups AS (
 SELECT currency,status,count(*)::text AS count,count(*) FILTER(WHERE bad)::text AS "invalidCount",sum(subtotal_cents::bigint)::text AS "subtotalCents",sum(total_cents::bigint)::text AS "totalCents",sum(paid_cents::bigint)::text AS "paidCents"
 FROM invoice_evidence WHERE issued_at >= $2::timestamptz AND issued_at < $3::timestamptz GROUP BY currency,status
), receipt_groups AS (
 SELECT p.currency,count(*)::text AS count,count(*) FILTER(WHERE i.id IS NULL OR i.bad OR p.currency<>i.currency OR p.amount_cents<=0 OR i.status IN ('draft','void'))::text AS "invalidCount",sum(p.amount_cents::bigint)::text AS "amountCents"
 FROM public.service_invoice_payments p JOIN scope s ON p.company_id=s.company_id LEFT JOIN invoice_evidence i ON i.company_id=p.company_id AND i.id=p.invoice_id
 WHERE p.company_id=$1 AND p.recorded_at >= $2::timestamptz AND p.recorded_at < $3::timestamptz
  AND NOT EXISTS (SELECT 1 FROM public.service_invoice_payment_reversals v WHERE v.company_id=p.company_id AND v.invoice_id=p.invoice_id AND v.payment_id=p.id)
 GROUP BY p.currency
), aging AS (
 SELECT i.currency,CASE WHEN i.due_at IS NULL THEN 'due_date_unknown' WHEN i.due_at>=s.at THEN 'current' WHEN i.due_at>=s.at-interval '30 days' THEN '1_30' WHEN i.due_at>=s.at-interval '60 days' THEN '31_60' ELSE '61_plus' END AS bucket,i.total_cents::bigint-i.paid_cents::bigint AS balance,i.bad
 FROM invoice_evidence i CROSS JOIN scope s WHERE i.status IN ('sent','partial','overdue') AND i.total_cents>i.paid_cents
), age_groups AS (
 SELECT currency,bucket,count(*)::text AS count,count(*) FILTER(WHERE bad)::text AS "invalidCount",sum(balance)::text AS "balanceCents" FROM aging GROUP BY currency,bucket
), job_groups AS (
 SELECT status,count(*)::text AS count FROM public.work_orders WHERE company_id=$1 AND company_id=(SELECT company_id FROM scope) AND created_at >= $2::timestamptz AND created_at < $3::timestamptz GROUP BY status
), quote_groups AS (
 SELECT status,count(*)::text AS count FROM public.estimates WHERE company_id=$1 AND company_id=(SELECT company_id FROM scope) AND created_at >= $2::timestamptz AND created_at < $3::timestamptz GROUP BY status
), period_visits AS (
 SELECT * FROM public.visits WHERE company_id=$1 AND company_id=(SELECT company_id FROM scope) AND scheduled_start >= $2::timestamptz AND scheduled_start < $3::timestamptz
), visit_groups AS (
 SELECT status,count(*)::text AS count FROM period_visits GROUP BY status
), staff_groups AS (
 SELECT assigned_user_id AS "staffId",count(*)::text AS count,count(*) FILTER(WHERE status='completed')::text AS completed,count(*) FILTER(WHERE scheduled_end<=scheduled_start)::text AS "invalidIntervals",
 coalesce(sum(floor(extract(epoch FROM scheduled_end-scheduled_start))) FILTER(WHERE scheduled_end>scheduled_start AND status<>'cancelled'),0)::text AS "plannedSeconds"
 FROM period_visits GROUP BY assigned_user_id ORDER BY assigned_user_id NULLS FIRST LIMIT 101
)
SELECT s.company_id AS "companyId",s.at AS "observedAt",
 coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM invoice_groups ORDER BY currency,status LIMIT 257) x),'[]'::jsonb) AS invoices,
 coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM receipt_groups ORDER BY currency LIMIT 257) x),'[]'::jsonb) AS receipts,
 coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM age_groups ORDER BY currency,bucket LIMIT 257) x),'[]'::jsonb) AS ages,
 coalesce((SELECT jsonb_agg(x) FROM job_groups x),'[]'::jsonb) AS jobs,
 coalesce((SELECT jsonb_agg(x) FROM quote_groups x),'[]'::jsonb) AS quotes,
 coalesce((SELECT jsonb_agg(x) FROM visit_groups x),'[]'::jsonb) AS visits,
 coalesce((SELECT jsonb_agg(x ORDER BY x."staffId" NULLS FIRST) FROM staff_groups x),'[]'::jsonb) AS staff FROM scope s`;
export async function readMonthlyReport(client,companyId,month){
 requireId(companyId);const period=monthRange(month);
 const result=await client.query(sql,[companyId,period.start,period.end]);if(result.rows.length!==1)throw Error('Invalid report snapshot');
 const row=result.rows[0];if(row.companyId!==companyId)throw Error('Report company scope mismatch');
 for(const k of ['invoices','receipts','ages','jobs','quotes','visits','staff'])if(!Array.isArray(row[k])||row[k].length>256)throw Error('Report group limit exceeded');
 return {companyId,period,observedAt:observedAt(row.observedAt),financial:financialProjection(row.invoices,row.receipts,row.ages),operations:operationsProjection(row.jobs,row.quotes,row.visits,row.staff),basis:{currencySeparated:true,ageingIsCurrent:true,recordedReceiptsAreSettlement:false,periodClosed:false,actualTimeVerified:false}};
}
