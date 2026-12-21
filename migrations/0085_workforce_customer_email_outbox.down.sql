-- Never erase customer email send records: removing one would let an approved email go out a second time.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.workforce_customer_email_outbox IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.workforce_customer_email_outbox) THEN
  RAISE EXCEPTION '0085 down refused, nothing was dropped: customer email send records exist' USING ERRCODE='55000';
 END IF;
END $guard$;
DROP TABLE public.workforce_customer_email_outbox;
DROP FUNCTION IF EXISTS public.workforce_customer_email_outbox_settle_once();
COMMIT;
