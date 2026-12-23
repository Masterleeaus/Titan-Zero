-- Rollback for 0095. A reversal is evidence that a recorded receipt was cancelled, so rollback
-- refuses while any reversal row exists and drops nothing.
BEGIN;
SET LOCAL row_security=off;
DO $floor$ BEGIN
 IF to_regclass('public.service_invoice_payment_reversals') IS NOT NULL THEN
  LOCK TABLE public.service_invoice_payment_reversals IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.service_invoice_payment_reversals) THEN
   RAISE EXCEPTION '0095 down refused, nothing was dropped: receipt reversals exist' USING ERRCODE='55000';
  END IF;
 END IF;
END $floor$;
-- Restore the 0048 invoice guard (balance never goes down).
CREATE OR REPLACE FUNCTION public.guard_service_invoice() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' OR NEW.paid_cents<>0 OR NEW.issued_at IS NOT NULL THEN
   RAISE EXCEPTION 'Invoice must start in draft' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
   SELECT 1 FROM public.estimates q JOIN public.work_orders j
    ON j.company_id=q.company_id AND j.id=q.work_order_id
   WHERE q.company_id=NEW.company_id AND q.id=NEW.quote_id AND q.status='approved'
    AND j.id=NEW.work_order_id AND j.status='completed' AND j.client_id=NEW.client_id
    AND q.client_id=NEW.client_id AND q.currency=NEW.currency AND j.currency=NEW.currency
    AND q.total_cents=j.total_cents AND q.subtotal_cents=NEW.subtotal_cents
    AND q.tax_cents=NEW.tax_cents AND q.total_cents=NEW.total_cents
  ) THEN RAISE EXCEPTION 'Invoice requires completed approved quote/job' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 -- Final invoice is the quote snapshot; do not reprice or reassign it.
 IF (NEW.id,NEW.company_id,NEW.quote_id,NEW.work_order_id,NEW.client_id,NEW.currency,NEW.subtotal_cents,NEW.tax_cents,NEW.total_cents,NEW.created_at)
 IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.quote_id,OLD.work_order_id,OLD.client_id,OLD.currency,OLD.subtotal_cents,OLD.tax_cents,OLD.total_cents,OLD.created_at)
 OR (OLD.status<>'draft' AND (NEW.due_at,NEW.issued_at) IS DISTINCT FROM (OLD.due_at,OLD.issued_at))
 OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at)
 OR NEW.paid_cents<OLD.paid_cents THEN
  RAISE EXCEPTION 'Invoice snapshot is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.status<>OLD.status AND NOT (
  (OLD.status='draft' AND NEW.status IN ('sent','paid','void')) OR
  (OLD.status IN ('sent','partial','overdue') AND NEW.status IN ('partial','paid','overdue','void'))
 ) THEN RAISE EXCEPTION 'Invalid invoice transition' USING ERRCODE='23514'; END IF;
 IF NEW.paid_cents<>COALESCE((SELECT sum(p.amount_cents) FROM public.service_invoice_payments p WHERE p.company_id=NEW.company_id AND p.invoice_id=NEW.id),0) THEN
  RAISE EXCEPTION 'Invoice balance must match receipt ledger' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
-- Restore the 0092 audit allowlist.
CREATE OR REPLACE FUNCTION public.business_append_audit(p_company uuid,p_actor text,p_action text,p_resource uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE actor_role text; resource_type text;
BEGIN
 actor_role:=public.business_actor_role(p_company,p_actor);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin') THEN
  RAISE EXCEPTION 'Business action denied' USING ERRCODE='42501';
 END IF;
 resource_type:=CASE p_action
  WHEN 'business.service.create' THEN 'business_service'
  WHEN 'business.service.replace' THEN 'business_service'
  WHEN 'business.quote.create' THEN 'estimate'
  WHEN 'business.quote.transition' THEN 'estimate'
  WHEN 'business.job.create' THEN 'work_order'
  WHEN 'business.job.transition' THEN 'work_order'
  WHEN 'business.job.cost_assessment' THEN 'work_order'
  WHEN 'business.job.competency_requirement' THEN 'work_order'
  WHEN 'business.credential.issue' THEN 'staff_credential'
  WHEN 'business.credential.revoke' THEN 'staff_credential'
  WHEN 'business.visit.create' THEN 'visit'
  WHEN 'business.visit.assign' THEN 'visit'
  WHEN 'business.visit.transition' THEN 'visit'
  WHEN 'business.invoice.create' THEN 'service_invoice'
  WHEN 'business.invoice.transition' THEN 'service_invoice'
  WHEN 'business.payment.record' THEN 'service_invoice_payment'
  WHEN 'business.invoice.share' THEN 'service_invoice_share_link'
  WHEN 'business.invoice.share_revoke' THEN 'service_invoice_share_link'
  WHEN 'business.asset.register' THEN 'business_asset'
  WHEN 'business.asset.condition' THEN 'business_asset'
  WHEN 'business.fleet.fuel.record' THEN 'business_vehicle_fuel'
  WHEN 'business.fleet.service.record' THEN 'business_vehicle_service'
  ELSE NULL END;
 IF resource_type IS NULL OR p_resource IS NULL THEN
  RAISE EXCEPTION 'Invalid business audit receipt' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,p_action,resource_type,p_resource::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_audit(uuid,text,text,uuid) TO desk_app;
DROP TABLE IF EXISTS public.service_invoice_payment_reversals;
DROP FUNCTION IF EXISTS public.guard_service_invoice_payment_reversal();
DROP FUNCTION IF EXISTS public.apply_service_invoice_payment_reversal();
DROP FUNCTION IF EXISTS public.reject_service_payment_reversal_mutation();
ALTER TABLE public.service_invoice_payments DROP CONSTRAINT IF EXISTS service_invoice_payments_company_invoice_id_key;
COMMIT;
