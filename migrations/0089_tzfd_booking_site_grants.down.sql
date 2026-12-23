-- Never silently remove recorded site permission history. Roll back application first.
BEGIN;
LOCK TABLE public.tzfd_site_connections IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='tzfd_site_connections' AND column_name='booking_grant_updated_at') THEN
  IF EXISTS(SELECT 1 FROM public.tzfd_site_connections WHERE booking_grant_updated_at IS NOT NULL OR booking_allowed)
  THEN RAISE EXCEPTION 'Recorded booking grants require reviewed roll-forward' USING ERRCODE='55000'; END IF;
 END IF;
END $guard$;
DROP TRIGGER IF EXISTS invalidate_tzfd_booking_site_grant ON public.tzfd_site_connections;
DROP FUNCTION IF EXISTS public.invalidate_tzfd_booking_site_grant();
DROP FUNCTION IF EXISTS public.set_tzfd_booking_site_grant(uuid,uuid,text,boolean,text);
ALTER TABLE public.tzfd_site_connections
 DROP COLUMN IF EXISTS booking_grant_updated_by,
 DROP COLUMN IF EXISTS booking_grant_revision_at,
 DROP COLUMN IF EXISTS booking_grant_updated_at,
 DROP COLUMN IF EXISTS booking_grant_paired_at,
 DROP COLUMN IF EXISTS booking_allowed;
-- Restore the pre-0089 site-management privilege shape only after guarded clean removal.
GRANT INSERT, UPDATE ON public.tzfd_site_connections TO desk_app;
COMMIT;
