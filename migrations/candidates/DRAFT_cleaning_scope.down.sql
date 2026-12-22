BEGIN;
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM public.cleaning_scope_revisions) THEN RAISE EXCEPTION 'Retain immutable scope evidence before rollback'; END IF;
END $guard$;
DROP FUNCTION IF EXISTS public.business_append_cleaning_scope_audit(uuid,text,uuid);
DROP TABLE IF EXISTS public.cleaning_scope_revisions;
COMMIT;
