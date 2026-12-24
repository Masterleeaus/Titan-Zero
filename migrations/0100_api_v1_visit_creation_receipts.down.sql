-- 0100 empty-only rollback. Disable v1 visit creation before invoking.
BEGIN;
SET LOCAL row_security=off;
DO $guard$
BEGIN
 IF to_regclass('public.api_v1_visit_creation_receipts') IS NOT NULL THEN
  LOCK TABLE public.api_v1_visit_creation_receipts IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.api_v1_visit_creation_receipts) THEN
   RAISE EXCEPTION 'API visit receipt down refused: creation receipts exist' USING ERRCODE='55000';
  END IF;
 END IF;
END $guard$;
DROP TABLE IF EXISTS public.api_v1_visit_creation_receipts;
COMMIT;
