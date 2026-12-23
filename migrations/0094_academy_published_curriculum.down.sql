-- #631: preserve all learner records and publication receipts.
-- Rollback is only safe before a publication or learner record has been written.
BEGIN;
SET LOCAL row_security=off;
DO $floor$
DECLARE t text; present boolean;
BEGIN
  -- Lock in dependency order before testing for evidence, so no concurrent writer
  -- can insert a row between the check and DROP.
  FOREACH t IN ARRAY ARRAY[
    'academy_publication_packages','academy_lesson_revisions','academy_publication_placements',
    'academy_enrolments','academy_learner_progress','academy_assessment_sessions'
  ] LOOP
    IF to_regclass('public.'||t) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE',t);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'academy_publication_packages','academy_lesson_revisions','academy_publication_placements',
    'academy_enrolments','academy_learner_progress','academy_assessment_sessions'
  ] LOOP
    IF to_regclass('public.'||t) IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)',t) INTO present;
      IF present THEN
        RAISE EXCEPTION '0094 down refused, nothing was dropped: Academy publication or learner evidence exists' USING ERRCODE='55000';
      END IF;
    END IF;
  END LOOP;
END $floor$;
DROP FUNCTION IF EXISTS public.academy_assign_course(uuid,text,text,text,text);
DROP FUNCTION IF EXISTS public.academy_revision_metadata(text);
DROP TABLE IF EXISTS public.academy_assessment_sessions;
DROP TABLE IF EXISTS public.academy_learner_progress;
DROP TABLE IF EXISTS public.academy_enrolments;
DROP TABLE IF EXISTS public.academy_publication_placements;
DROP TABLE IF EXISTS public.academy_lesson_revisions;
DROP TABLE IF EXISTS public.academy_publication_packages;
COMMIT;
