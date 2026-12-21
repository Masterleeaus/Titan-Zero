-- Never erase duty repeat evidence: removing it would let teams ask again about items already asked about.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.workforce_duty_item_claims IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.workforce_duty_item_claims) THEN
  RAISE EXCEPTION '0084 down refused, nothing was dropped: duty item claims exist' USING ERRCODE='55000';
 END IF;
END $guard$;
DROP TABLE public.workforce_duty_item_claims;
COMMIT;
