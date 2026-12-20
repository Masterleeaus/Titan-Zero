-- Reverses 0083. Roll back the application first. Refuses while any calendar asks for notice, because dropping
-- the column would quietly let customers book with no notice. Set those calendars to 0 minutes first.
BEGIN;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.chatbot_booking_calendars WHERE min_notice_minutes <> 0) THEN
  RAISE EXCEPTION 'booking calendars require notice; keep 0083' USING ERRCODE = '55000';
 END IF;
END $$;
ALTER TABLE public.chatbot_booking_calendars
 DROP CONSTRAINT IF EXISTS chatbot_booking_calendars_min_notice_chk,
 DROP CONSTRAINT IF EXISTS chatbot_booking_calendars_version_chk,
 DROP CONSTRAINT IF EXISTS chatbot_booking_calendars_slot_interval_chk,
 DROP COLUMN IF EXISTS min_notice_minutes,
 DROP COLUMN IF EXISTS slot_interval_minutes,
 DROP COLUMN IF EXISTS version;
COMMIT;
