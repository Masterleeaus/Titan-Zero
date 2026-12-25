-- Remove only the additive guard. Existing booking/visit synchronization and data are preserved.
BEGIN;
DROP TRIGGER IF EXISTS chatbot_booking_zz_linked_visit_overlap_guard ON public.chatbot_appointments;
DROP FUNCTION IF EXISTS public.guard_booking_linked_visit_overlap();
COMMIT;
