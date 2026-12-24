-- Never erase grant use records: they show what a team sent without a per-email approval. Refuses while any exist.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.autonomy_grant_uses IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.autonomy_grant_uses) THEN
  RAISE EXCEPTION '0096 down refused, nothing was dropped: autonomy grant uses exist' USING ERRCODE='55000';
 END IF;
END $guard$;
REVOKE EXECUTE ON FUNCTION public.record_reviewed_autonomy_grant(uuid,text,text,text,text,text,text,text,text,text,text,integer,timestamptz) FROM desk_app;
REVOKE EXECUTE ON FUNCTION public.revoke_reviewed_autonomy_grant(uuid,text,text,text,text,text,text) FROM desk_app;
DROP FUNCTION IF EXISTS public.consume_autonomy_grant(uuid,text,text,text,text,text,text);
DROP TABLE public.autonomy_grant_uses;
COMMIT;
