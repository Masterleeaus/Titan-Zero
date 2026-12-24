-- 0099 rollback. Never erase a receipt: doing so could turn a retry into a new customer or property.
-- Disable the customer/property creation routes before invoking this empty-only rollback.
BEGIN;
SET LOCAL row_security=off;
DO $guard$
BEGIN
  IF to_regclass('public.api_v1_customer_creation_receipts') IS NOT NULL THEN
    LOCK TABLE public.api_v1_customer_creation_receipts IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM public.api_v1_customer_creation_receipts) THEN
      RAISE EXCEPTION 'API customer receipt down refused, nothing was dropped: creation receipts exist' USING ERRCODE='55000';
    END IF;
  END IF;
END $guard$;
DROP TABLE IF EXISTS public.api_v1_customer_creation_receipts;
COMMIT;
