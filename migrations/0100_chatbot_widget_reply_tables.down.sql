-- Rollback for 0100. A widget or signing key in use would stop working on customers' sites, so rollback refuses
-- while either exists, and an unsent staff draft is someone's work, so it refuses for those too. Rate counters and
-- reply claims are disposable.
BEGIN;
SET LOCAL row_security=off;
DO $floor$ BEGIN
 IF to_regclass('public.widget_chatbot_configs') IS NOT NULL THEN
  LOCK TABLE public.widget_chatbot_configs IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.widget_chatbot_configs) THEN
   RAISE EXCEPTION '0100 down refused, nothing was dropped: chat widgets exist' USING ERRCODE='55000';
  END IF;
 END IF;
 IF to_regclass('public.widget_embed_keys') IS NOT NULL THEN
  LOCK TABLE public.widget_embed_keys IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.widget_embed_keys) THEN
   RAISE EXCEPTION '0100 down refused, nothing was dropped: widget signing keys exist' USING ERRCODE='55000';
  END IF;
 END IF;
 IF to_regclass('public.chatbot_staff_drafts') IS NOT NULL THEN
  LOCK TABLE public.chatbot_staff_drafts IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.chatbot_staff_drafts) THEN
   RAISE EXCEPTION '0100 down refused, nothing was dropped: staff reply drafts exist' USING ERRCODE='55000';
  END IF;
 END IF;
END $floor$;
DROP TABLE IF EXISTS public.chatbot_staff_drafts;
DROP TABLE IF EXISTS public.chatbot_reply_turns;
DROP TABLE IF EXISTS public.widget_rate_limits;
DROP TABLE IF EXISTS public.widget_embed_keys;
DROP TABLE IF EXISTS public.widget_chatbot_configs;
COMMIT;
