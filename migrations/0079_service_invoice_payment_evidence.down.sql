-- Legacy rows may have no receipt evidence. Never remove evidence from a recorded payment.
BEGIN;
LOCK TABLE public.service_invoice_payments IN ACCESS EXCLUSIVE MODE;
DO $floor$ BEGIN
 IF EXISTS (SELECT 1 FROM public.service_invoice_payments
  WHERE received_on IS NOT NULL OR payment_reference IS NOT NULL OR evidence_note IS NOT NULL OR recorded_by IS NOT NULL) THEN
  RAISE EXCEPTION '0079 down refused, nothing was dropped: receipt evidence exists' USING ERRCODE='55000';
 END IF;
END $floor$;
DROP TRIGGER IF EXISTS service_invoice_payment_evidence_guard ON public.service_invoice_payments;
DROP FUNCTION IF EXISTS public.guard_service_invoice_payment_evidence();
ALTER TABLE public.service_invoice_payments DROP CONSTRAINT IF EXISTS service_invoice_payment_evidence_complete;
ALTER TABLE public.service_invoice_payments
 DROP COLUMN IF EXISTS received_on,
 DROP COLUMN IF EXISTS payment_reference,
 DROP COLUMN IF EXISTS evidence_note,
 DROP COLUMN IF EXISTS recorded_by;
COMMIT;
