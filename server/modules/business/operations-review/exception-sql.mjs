// Observations from canonical records. No task, approval, notification or status mutation.
// Completed/unbilled uses a labelled 60-minute display grace, not the Smart Task's configured trigger.
// Overdue means a recorded due timestamp and unpaid balance, not verified bank settlement.
export const exceptionCte=`WITH authority AS (
 SELECT nullif(current_setting('app.company_id',true),'')::uuid AS co,now() AS observed
 ), exceptions AS (
 SELECT j.company_id AS "companyId",j.id,'completed_unbilled' AS bucket,'job' AS "linkKind",j.id AS "linkId",left(j.title,300) AS title,j.status,j.completed_at AS at
 FROM public.work_orders j JOIN authority a ON j.company_id=a.co WHERE j.company_id=$1 AND j.status='completed' AND j.completed_at<=a.observed-interval '60 minutes'
 AND NOT EXISTS(SELECT 1 FROM public.service_invoices i WHERE i.company_id=j.company_id AND i.work_order_id=j.id)
 UNION ALL SELECT i.company_id,i.id,'invoice_overdue','invoice',i.id,'Service invoice',i.status,i.due_at FROM public.service_invoices i JOIN authority a ON i.company_id=a.co
 WHERE i.company_id=$1 AND i.status IN ('sent','partial','overdue') AND i.paid_cents<i.total_cents AND i.due_at<a.observed
 UNION ALL SELECT v.company_id,v.id,'visit_past_scheduled','job',j.id,left(j.title,300),v.status,v.scheduled_end FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id JOIN authority a ON v.company_id=a.co
 WHERE v.company_id=$1 AND j.status NOT IN ('cancelled','completed') AND v.status='scheduled' AND v.scheduled_end<a.observed
 UNION ALL SELECT v.company_id,v.id,'visit_unassigned','job',j.id,left(j.title,300),v.status,v.scheduled_start FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id JOIN authority a ON v.company_id=a.co
 WHERE v.company_id=$1 AND j.status NOT IN ('cancelled','completed') AND v.status='scheduled' AND v.assigned_user_id IS NULL
 UNION ALL SELECT j.company_id,j.id,'open_job_no_visit','job',j.id,left(j.title,300),j.status,j.updated_at FROM public.work_orders j JOIN authority a ON j.company_id=a.co WHERE j.company_id=$1 AND j.status IN ('scheduled','in_progress')
 AND NOT EXISTS(SELECT 1 FROM public.visits v WHERE v.company_id=j.company_id AND v.work_order_id=j.id AND (v.status IN ('arrived','in_progress') OR (v.status='scheduled' AND v.scheduled_end>=a.observed)))
 UNION ALL SELECT q.company_id,q.id,'quote_past_expiry','quote',q.id,left(coalesce(q.service_name,'Quote'),300),q.status,q.expires_at FROM public.estimates q JOIN authority a ON q.company_id=a.co WHERE q.company_id=$1 AND q.status='sent' AND q.expires_at<a.observed
 UNION ALL SELECT q.company_id,q.id,'quote_expiring','quote',q.id,left(coalesce(q.service_name,'Quote'),300),q.status,q.expires_at FROM public.estimates q JOIN authority a ON q.company_id=a.co WHERE q.company_id=$1 AND q.status='sent' AND q.expires_at>=a.observed AND q.expires_at<a.observed+interval '7 days'
 UNION ALL SELECT i.company_id,i.id,'invoice_draft','invoice',i.id,'Draft service invoice',i.status,i.created_at FROM public.service_invoices i JOIN authority a ON i.company_id=a.co WHERE i.company_id=$1 AND i.status='draft'
 )`;
