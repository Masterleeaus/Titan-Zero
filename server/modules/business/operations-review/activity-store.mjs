import {scope,snapshotTime,snapshotPage} from './snapshot.mjs';
import {offsetValue} from './validation.mjs';
import {activityKind,activityDays,activityRow} from './activity-policy.mjs';
// Real recorded timestamps only. No inference from updated_at or synthesized historical transitions.
// Record creation, explicit visit/job milestones and payment recording, not bank settlement.
export async function readActivity(c,company,kind='all',days=7,offset=0){
 const co=scope(company);activityKind(kind);activityDays(days);offsetValue(offset);
 const rows=(await c.query(`WITH authority AS (
 SELECT nullif(current_setting('app.company_id',true),'')::uuid AS co,now() AS observed
 ), events AS (
 SELECT j.company_id AS "companyId",j.id,'job_created' AS kind,left(j.title,300) AS title,'job' AS "linkKind",j.id AS "linkId",j.created_at AS at FROM public.work_orders j JOIN authority a ON j.company_id=a.co WHERE j.company_id=$1
 UNION ALL SELECT j.company_id,j.id,'job_completed',left(j.title,300),'job',j.id,j.completed_at FROM public.work_orders j JOIN authority a ON j.company_id=a.co WHERE j.company_id=$1 AND j.status='completed'
 UNION ALL SELECT q.company_id,q.id,'quote_created',left(coalesce(q.service_name,'Quote'),300),'quote',q.id,q.created_at FROM public.estimates q JOIN authority a ON q.company_id=a.co WHERE q.company_id=$1
 UNION ALL SELECT q.company_id,q.id,'quote_sent',left(coalesce(q.service_name,'Quote'),300),'quote',q.id,q.sent_at FROM public.estimates q JOIN authority a ON q.company_id=a.co WHERE q.company_id=$1
 UNION ALL SELECT v.company_id,v.id,'visit_arrived',left(j.title,300),'job',j.id,v.arrived_at FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id JOIN authority a ON v.company_id=a.co WHERE v.company_id=$1
 UNION ALL SELECT v.company_id,v.id,'visit_completed',left(j.title,300),'job',j.id,v.completed_at FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id JOIN authority a ON v.company_id=a.co WHERE v.company_id=$1 AND v.status='completed'
 UNION ALL SELECT i.company_id,i.id,'invoice_created','Service invoice','invoice',i.id,i.created_at FROM public.service_invoices i JOIN authority a ON i.company_id=a.co WHERE i.company_id=$1
 UNION ALL SELECT i.company_id,i.id,'invoice_issued','Service invoice','invoice',i.id,i.issued_at FROM public.service_invoices i JOIN authority a ON i.company_id=a.co WHERE i.company_id=$1
 UNION ALL SELECT p.company_id,p.id,'payment_recorded','Recorded payment','invoice',i.id,p.recorded_at FROM public.service_invoice_payments p JOIN public.service_invoices i ON i.company_id=p.company_id AND i.id=p.invoice_id JOIN authority a ON p.company_id=a.co WHERE p.company_id=$1
 ), selected AS (
 SELECT e.* FROM events e CROSS JOIN authority a WHERE ($2='all' OR e.kind=$2) AND e.at>=a.observed-($3::integer*interval '24 hours') AND e.at<=a.observed
 ORDER BY e.at DESC,e.kind,e.id LIMIT 31 OFFSET $4
 ) SELECT a.co AS "companyId",a.observed AS "observedAt",coalesce((SELECT jsonb_agg(s ORDER BY at DESC,kind,id) FROM selected s),'[]'::jsonb) AS items FROM authority a`,[co,kind,days,offset])).rows;
 if(rows.length!==1)throw Error('Activity snapshot unavailable');const observedAt=snapshotTime(rows[0],co),p=snapshotPage(rows[0].items,co,offset,r=>r.kind);
 return {...p,kind,days,observedAt,rows:p.rows.map(r=>activityRow(r,co,observedAt,days)),completeAuditHistory:false,settlementVerified:false};
}
