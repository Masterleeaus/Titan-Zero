-- Reverses 0087. Roll back the application first. Refuses while any booking belongs to a series or any series
-- request receipt is stored, because dropping them would quietly turn repeat visits into unrelated bookings.
BEGIN;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.chatbot_appointments WHERE series_id IS NOT NULL) THEN
  RAISE EXCEPTION 'bookings belong to a series; keep 0087' USING ERRCODE = '55000';
 END IF;
 IF EXISTS (SELECT 1 FROM public.chatbot_booking_requests WHERE operation = 'series') THEN
  RAISE EXCEPTION 'series request receipts are stored; keep 0087' USING ERRCODE = '55000';
 END IF;
END $$;
ALTER TABLE public.chatbot_booking_requests DROP CONSTRAINT IF EXISTS chatbot_booking_requests_operation_chk;
ALTER TABLE public.chatbot_booking_requests ADD CONSTRAINT chatbot_booking_requests_operation_chk
 CHECK (operation IN ('create', 'reschedule', 'cancel'));
DROP INDEX IF EXISTS public.chatbot_appointments_series_uidx;
ALTER TABLE public.chatbot_appointments
 DROP CONSTRAINT IF EXISTS chatbot_appointments_series_chk,
 DROP COLUMN IF EXISTS series_index,
 DROP COLUMN IF EXISTS series_id;
COMMIT;
