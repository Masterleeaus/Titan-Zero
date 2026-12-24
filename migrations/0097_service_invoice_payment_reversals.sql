-- #1115 / #684: reverse a receipt that was recorded in error or later bounced.
-- Append-only: the original receipt is never changed or deleted. One reversal
-- row cancels one whole receipt, and a database trigger lowers the invoice
-- balance so paid_cents always equals receipts minus reversals.
-- No refund, payout or other money movement happens here.
BEGIN;
DO $role$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Receipt reversals require restricted desk_app';
 END IF;
END $role$;

-- A reversal names its receipt by company, invoice and id together.
DO $uq$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='service_invoice_payments_company_invoice_id_key') THEN
  ALTER TABLE public.service_invoice_payments
   ADD CONSTRAINT service_invoice_payments_company_invoice_id_key UNIQUE (company_id,invoice_id,id);
 END IF;
END $uq$;

CREATE TABLE IF NOT EXISTS public.service_invoice_payment_reversals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 payment_id uuid NOT NULL,
 amount_cents integer NOT NULL CHECK (amount_cents>0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000 AND reason !~ '[[:cntrl:]]'),
 reversed_by text NOT NULL CHECK (length(btrim(reversed_by)) BETWEEN 1 AND 255 AND reversed_by !~ '[[:cntrl:]]'),
 idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$'),
 reversed_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (company_id,payment_id),
 UNIQUE (company_id,invoice_id,idempotency_key),
 FOREIGN KEY (company_id,invoice_id,payment_id)
  REFERENCES public.service_invoice_payments(company_id,invoice_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (company_id,invoice_id) REFERENCES public.service_invoices(company_id,id) ON DELETE RESTRICT
);

-- Reversal must match its receipt exactly and run in the receipt's own company.
CREATE OR REPLACE FUNCTION public.guard_service_invoice_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE tenant uuid; p public.service_invoice_payments%ROWTYPE;
BEGIN
 tenant:=nullif(current_setting('app.company_id',true),'')::uuid;
 IF tenant IS DISTINCT FROM NEW.company_id THEN
  RAISE EXCEPTION 'Receipt reversal company scope required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO p FROM public.service_invoice_payments
  WHERE company_id=NEW.company_id AND invoice_id=NEW.invoice_id AND id=NEW.payment_id;
 IF NOT FOUND OR p.amount_cents<>NEW.amount_cents OR p.currency<>NEW.currency THEN
  RAISE EXCEPTION 'Reversal must match its receipt' USING ERRCODE='23514';
 END IF;
 NEW.reversed_at:=now();
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_service_invoice_payment_reversal() FROM PUBLIC;
DROP TRIGGER IF EXISTS service_invoice_payment_reversal_guard ON public.service_invoice_payment_reversals;
CREATE TRIGGER service_invoice_payment_reversal_guard BEFORE INSERT ON public.service_invoice_payment_reversals
 FOR EACH ROW EXECUTE FUNCTION public.guard_service_invoice_payment_reversal();

-- The reversal trigger is the only writer that lowers a balance.
CREATE OR REPLACE FUNCTION public.apply_service_invoice_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE i public.service_invoices%ROWTYPE; next_paid integer;
BEGIN
 SELECT * INTO i FROM public.service_invoices WHERE company_id=NEW.company_id AND id=NEW.invoice_id FOR UPDATE;
 IF NOT FOUND OR i.status NOT IN ('partial','paid','overdue') OR i.currency<>NEW.currency OR i.paid_cents<NEW.amount_cents THEN
  RAISE EXCEPTION 'Receipt cannot be reversed' USING ERRCODE='23514';
 END IF;
 next_paid:=i.paid_cents-NEW.amount_cents;
 UPDATE public.service_invoices SET paid_cents=next_paid,
  status=CASE WHEN i.status='overdue' OR i.due_at<now() THEN 'overdue' WHEN next_paid=0 THEN 'sent' ELSE 'partial' END,
  paid_at=NULL, updated_at=now()
  WHERE company_id=NEW.company_id AND id=NEW.invoice_id;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS service_invoice_payment_reversal_apply ON public.service_invoice_payment_reversals;
CREATE TRIGGER service_invoice_payment_reversal_apply AFTER INSERT ON public.service_invoice_payment_reversals
 FOR EACH ROW EXECUTE FUNCTION public.apply_service_invoice_payment_reversal();

CREATE OR REPLACE FUNCTION public.reject_service_payment_reversal_mutation() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN RAISE EXCEPTION 'Receipt reversals are append-only' USING ERRCODE='42501'; END $fn$;
DROP TRIGGER IF EXISTS service_payment_reversal_immutable ON public.service_invoice_payment_reversals;
CREATE TRIGGER service_payment_reversal_immutable BEFORE UPDATE OR DELETE ON public.service_invoice_payment_reversals
 FOR EACH ROW EXECUTE FUNCTION public.reject_service_payment_reversal_mutation();
DROP TRIGGER IF EXISTS service_payment_reversal_no_truncate ON public.service_invoice_payment_reversals;
CREATE TRIGGER service_payment_reversal_no_truncate BEFORE TRUNCATE ON public.service_invoice_payment_reversals
 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_service_payment_reversal_mutation();

-- Invoice guard (from 0048): the balance may now go down, but only to match
-- receipts minus reversals. A paid invoice may return to sent/partial/overdue.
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
 OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at) THEN
  RAISE EXCEPTION 'Invoice snapshot is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.status<>OLD.status AND NOT (
  (OLD.status='draft' AND NEW.status IN ('sent','paid','void')) OR
  (OLD.status IN ('sent','partial','overdue') AND NEW.status IN ('partial','paid','overdue','void')) OR
  (OLD.status IN ('partial','paid','overdue') AND NEW.status IN ('sent','partial','overdue') AND NEW.paid_cents<OLD.paid_cents)
 ) THEN RAISE EXCEPTION 'Invalid invoice transition' USING ERRCODE='23514'; END IF;
 IF NEW.paid_cents<>COALESCE((SELECT sum(p.amount_cents) FROM public.service_invoice_payments p WHERE p.company_id=NEW.company_id AND p.invoice_id=NEW.id),0)
   -COALESCE((SELECT sum(r.amount_cents) FROM public.service_invoice_payment_reversals r WHERE r.company_id=NEW.company_id AND r.invoice_id=NEW.id),0) THEN
  RAISE EXCEPTION 'Invoice balance must match receipt ledger' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;

ALTER TABLE public.service_invoice_payment_reversals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_invoice_payment_reversals_tenant_boundary ON public.service_invoice_payment_reversals;
CREATE POLICY service_invoice_payment_reversals_tenant_boundary ON public.service_invoice_payment_reversals FOR ALL TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.service_invoice_payment_reversals FROM PUBLIC,desk_app;
GRANT SELECT,INSERT ON public.service_invoice_payment_reversals TO desk_app;

-- Audit allowlist (0092) plus business.payment.reverse.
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
  WHEN 'business.payment.reverse' THEN 'service_invoice_payment_reversal'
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
COMMIT;
