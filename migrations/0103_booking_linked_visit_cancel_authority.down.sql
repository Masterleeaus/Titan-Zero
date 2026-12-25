-- Remove only the additive cancellation authority guard; historical data remains unchanged.
BEGIN;
DROP TRIGGER IF EXISTS business_visit_zz_booking_cancel_guard ON public.visits;
DROP FUNCTION IF EXISTS public.guard_linked_visit_cancel_authority();
COMMIT;
