-- #630 (Scheduled donor: booking_services.min_notice and owner-edited weekly hours).
-- Adds minimum booking notice and a start-time interval to each booking calendar (Scheduled slot_interval_minutes),
-- and a version so an owner's edit of a calendar's hours, breaks, buffer, notice or interval cannot silently
-- overwrite another edit. Existing calendars keep 0 minutes of notice and no interval (start times step by the
-- booking length, today's behaviour) and start at version 1. Reapplying changes nothing.
BEGIN;
ALTER TABLE public.chatbot_booking_calendars
 ADD COLUMN IF NOT EXISTS min_notice_minutes integer NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS slot_interval_minutes integer,
 ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chatbot_booking_calendars_min_notice_chk') THEN
  ALTER TABLE public.chatbot_booking_calendars ADD CONSTRAINT chatbot_booking_calendars_min_notice_chk
   CHECK (min_notice_minutes >= 0 AND min_notice_minutes <= 43200);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chatbot_booking_calendars_slot_interval_chk') THEN
  ALTER TABLE public.chatbot_booking_calendars ADD CONSTRAINT chatbot_booking_calendars_slot_interval_chk
   CHECK (slot_interval_minutes IS NULL OR (slot_interval_minutes >= 5 AND slot_interval_minutes <= 240));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chatbot_booking_calendars_version_chk') THEN
  ALTER TABLE public.chatbot_booking_calendars ADD CONSTRAINT chatbot_booking_calendars_version_chk
   CHECK (version > 0);
 END IF;
END $$;
COMMIT;
