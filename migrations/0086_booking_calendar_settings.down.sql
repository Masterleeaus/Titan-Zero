-- Reverses 0086. Roll back the application first. Refuses while any calendar uses
-- non-default notice or start intervals, so rollback cannot silently discard those settings.
BEGIN;
-- Keep the refusal check and column removal atomic with respect to settings writes.
LOCK TABLE public.chatbot_booking_calendars IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.chatbot_booking_calendars WHERE min_notice_minutes <> 0 OR slot_interval_minutes IS NOT NULL) THEN
  RAISE EXCEPTION 'booking calendars use notice or slot intervals; keep 0086' USING ERRCODE = '55000';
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
