-- #706 booking side with #630: recurring cleans. A customer booking can repeat weekly, fortnightly or every four
-- weeks for a set number of visits. Each visit stays an ordinary row in chatbot_appointments; series_id groups them
-- and series_index (1 = first visit) orders them. The repeat-request ledger gains a 'series' key space so a retried
-- series request returns the same visits. Existing bookings are unchanged (both columns null). Reapplying changes
-- nothing.
BEGIN;
ALTER TABLE public.chatbot_appointments
 ADD COLUMN IF NOT EXISTS series_id varchar,
 ADD COLUMN IF NOT EXISTS series_index smallint;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chatbot_appointments_series_chk') THEN
  ALTER TABLE public.chatbot_appointments ADD CONSTRAINT chatbot_appointments_series_chk CHECK (
   (series_id IS NULL AND series_index IS NULL)
   OR (series_id IS NOT NULL AND series_index IS NOT NULL
       AND length(series_id) BETWEEN 1 AND 64 AND series_index BETWEEN 1 AND 52));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS chatbot_appointments_series_uidx
 ON public.chatbot_appointments (company_id, series_id, series_index) WHERE series_id IS NOT NULL;
ALTER TABLE public.chatbot_booking_requests DROP CONSTRAINT IF EXISTS chatbot_booking_requests_operation_chk;
ALTER TABLE public.chatbot_booking_requests ADD CONSTRAINT chatbot_booking_requests_operation_chk
 CHECK (operation IN ('create', 'reschedule', 'cancel', 'series'));
COMMIT;
