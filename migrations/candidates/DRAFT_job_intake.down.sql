BEGIN;
DO $guard$ BEGIN IF EXISTS(SELECT 1 FROM public.job_intake_assessments) OR EXISTS(SELECT 1 FROM public.job_intake_template_revisions) THEN RAISE EXCEPTION 'Intake evidence requires retention review before rollback'; END IF; END $guard$;
DROP FUNCTION IF EXISTS public.business_append_job_intake_audit(uuid,text,text,uuid);
DROP TABLE IF EXISTS public.job_intake_assessments;
DROP TABLE IF EXISTS public.job_intake_template_revisions;
COMMIT;
