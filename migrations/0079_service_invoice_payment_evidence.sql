-- #1115: record the evidence trail for staff-confirmed invoice receipts.
-- Existing payments remain present but unverified until reconciled; new API writes require evidence.
BEGIN;
LOCK TABLE public.service_invoice_payments IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.service_invoice_payments
 ADD COLUMN received_on date,
 ADD COLUMN payment_reference text,
 ADD COLUMN evidence_note text,
 ADD COLUMN recorded_by text,
 ADD CONSTRAINT service_invoice_payment_evidence_complete CHECK (
  (received_on IS NULL AND payment_reference IS NULL AND evidence_note IS NULL AND recorded_by IS NULL)
  OR
  (received_on IS NOT NULL
   AND payment_reference IS NOT NULL AND length(btrim(payment_reference)) BETWEEN 1 AND 128 AND payment_reference !~ '[[:cntrl:]]'
   AND evidence_note IS NOT NULL AND length(btrim(evidence_note)) BETWEEN 1 AND 1000 AND evidence_note !~ '[[:cntrl:]]'
   AND recorded_by IS NOT NULL AND length(btrim(recorded_by)) BETWEEN 1 AND 255 AND recorded_by !~ '[[:cntrl:]]')
 );

CREATE OR REPLACE FUNCTION public.guard_service_invoice_payment_evidence()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE tenant uuid;
BEGIN
 tenant:=nullif(current_setting('app.company_id',true),'')::uuid;
 IF tenant IS DISTINCT FROM NEW.company_id THEN
  RAISE EXCEPTION 'Invoice payment company scope required' USING ERRCODE='42501';
 END IF;
 IF NEW.received_on IS NULL OR NEW.payment_reference IS NULL OR btrim(NEW.payment_reference)=''
  OR NEW.evidence_note IS NULL OR btrim(NEW.evidence_note)=''
  OR NEW.recorded_by IS NULL OR btrim(NEW.recorded_by)='' THEN
  RAISE EXCEPTION 'Verified payment receipt evidence required' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_service_invoice_payment_evidence() FROM PUBLIC;
DROP TRIGGER IF EXISTS service_invoice_payment_evidence_guard ON public.service_invoice_payments;
CREATE TRIGGER service_invoice_payment_evidence_guard BEFORE INSERT ON public.service_invoice_payments
 FOR EACH ROW EXECUTE FUNCTION public.guard_service_invoice_payment_evidence();
COMMIT;
