BEGIN;
-- Serialize the evidence guard with concurrent writes before dropping any table.
LOCK TABLE public.tzfd_plugin_checkout_intents IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.tzfd_plugin_checkout_intents) THEN
  RAISE EXCEPTION 'Plugin checkout receipt evidence exists' USING ERRCODE='55000';
 END IF;
END $guard$;
DROP TABLE IF EXISTS public.tzfd_plugin_checkout_intents;
COMMIT;
