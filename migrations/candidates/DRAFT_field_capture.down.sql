BEGIN;
DO $guard$ BEGIN IF EXISTS(SELECT 1 FROM public.field_capture_notes) OR EXISTS(SELECT 1 FROM public.field_capture_reviews) THEN RAISE EXCEPTION 'Capture evidence requires retention review before rollback'; END IF; END $guard$;
DROP FUNCTION IF EXISTS public.business_append_field_capture_audit(uuid,text,text,uuid);
DROP TABLE IF EXISTS public.field_capture_reviews;
DROP TABLE IF EXISTS public.field_capture_notes;
COMMIT;
