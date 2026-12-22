-- Never erase autonomy evidence or owner grant records: removing them would let earned autonomy be granted on evidence
-- that can no longer be reviewed. Refuses while any row exists; drops only an empty schema.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.autonomy_reviewed_grants, public.autonomy_supervision_observations, public.autonomy_output_verifications,
 public.autonomy_output_evidence, public.autonomy_supervision_epochs IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.autonomy_supervision_epochs) OR EXISTS (SELECT 1 FROM public.autonomy_output_evidence)
  OR EXISTS (SELECT 1 FROM public.autonomy_output_verifications) OR EXISTS (SELECT 1 FROM public.autonomy_supervision_observations)
  OR EXISTS (SELECT 1 FROM public.autonomy_reviewed_grants) THEN
  RAISE EXCEPTION '0087 down refused, nothing was dropped: autonomy evidence exists' USING ERRCODE='55000';
 END IF;
END $guard$;
DROP TRIGGER IF EXISTS autonomy_epoch_regression ON public.autonomy_supervision_epochs;
DROP FUNCTION IF EXISTS public.regress_reviewed_autonomy_grants();
DROP FUNCTION IF EXISTS public.revoke_reviewed_autonomy_grant(uuid,text,text,text,text,text,text);
DROP FUNCTION IF EXISTS public.record_reviewed_autonomy_grant(uuid,text,text,text,text,text,text,text,text,text,text,integer,timestamptz);
DROP FUNCTION IF EXISTS public.interrupt_autonomy_supervision(uuid,text,text,text,text,text,text,text);
DROP FUNCTION IF EXISTS public.advance_autonomy_supervision(uuid,text,text,text,text,text,text,text,text,timestamptz,timestamptz);
DROP FUNCTION IF EXISTS public.record_autonomy_outcome(uuid,text,text,text,text,text,text,text,text,text,timestamptz,boolean);
DROP FUNCTION IF EXISTS public.verify_autonomy_output(uuid,text,text,text,text,text,text,text,integer,text);
DROP TABLE public.autonomy_reviewed_grants;
DROP TABLE public.autonomy_supervision_observations;
DROP TABLE public.autonomy_output_verifications;
DROP TABLE public.autonomy_output_evidence;
DROP TABLE public.autonomy_supervision_epochs;
COMMIT;
