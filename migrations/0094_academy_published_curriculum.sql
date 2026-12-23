-- #631: immutable, versioned native Academy publication snapshots.
-- Shared owner-approved curriculum only; no tenant/learner records or assessor files.
-- Raw lesson bodies may include knowledge-check answers. Only the trusted server
-- import/read adapter can access them; never grant direct learner or desk_app access.
BEGIN;
CREATE TABLE IF NOT EXISTS public.academy_publication_packages (
  manifest_sha256 text PRIMARY KEY CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  source_commit text NOT NULL CHECK (source_commit ~ '^[0-9a-f]{40}$'),
  approved_count integer NOT NULL CHECK (approved_count > 0),
  staged_count integer NOT NULL CHECK (staged_count > 0 AND staged_count <= approved_count),
  imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.academy_lesson_revisions (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,100}$'),
  lesson_id text NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  UNIQUE (lesson_id, content_hash),
  CHECK (body->>'id' IS NOT DISTINCT FROM lesson_id),
  CHECK (body->>'status' IS NOT DISTINCT FROM 'PUBLISHED')
);
CREATE TABLE IF NOT EXISTS public.academy_publication_placements (
  manifest_sha256 text NOT NULL REFERENCES public.academy_publication_packages(manifest_sha256) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  course_id text NOT NULL CHECK (course_id ~ '^[a-z][a-z0-9_-]{0,63}$' AND course_id <> 'handyman'),
  vertical_id text NOT NULL CHECK (vertical_id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  PRIMARY KEY (manifest_sha256, revision_id, course_id)
);
CREATE INDEX IF NOT EXISTS academy_publication_course_lookup ON public.academy_publication_placements(manifest_sha256, course_id, vertical_id, revision_id);
REVOKE ALL ON public.academy_publication_packages, public.academy_lesson_revisions, public.academy_publication_placements FROM PUBLIC, desk_app;
-- Tenant-specific learner records; no credential or job-eligibility writes.
CREATE TABLE IF NOT EXISTS public.academy_enrolments (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  course_id text NOT NULL CHECK (course_id ~ '^[a-z][a-z0-9_-]{0,63}
  vertical_id text NOT NULL CHECK (vertical_id ~ '^[a-z][a-z0-9_-]{0,63}
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
  assigned_by varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,learner_id,course_id)
);
CREATE TABLE IF NOT EXISTS public.academy_learner_progress (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  best_verified_score integer CHECK (best_verified_score BETWEEN 0 AND 100),
  last_viewed_at timestamptz,
  PRIMARY KEY (company_id,learner_id,revision_id)
);
CREATE TABLE IF NOT EXISTS public.academy_assessment_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('knowledge_check','practical')),
  status text NOT NULL CHECK (status IN ('in_progress','submitted','signed_off')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS academy_open_assessments_lookup ON public.academy_assessment_sessions(company_id,learner_id) WHERE status='in_progress';
DO $rls$
DECLARE t text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'Academy requires restricted desk_app';
 END IF;
 FOREACH t IN ARRAY ARRAY['academy_enrolments','academy_learner_progress','academy_assessment_sessions'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
   EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
   EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
   EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
 END LOOP;
END $rls$;
-- The only enrolment write granted to desk_app checks current actor and learner
-- membership plus exact published placement; no self-enrolment or score grant.
CREATE OR REPLACE FUNCTION public.academy_assign_course(p_company uuid,p_actor text,p_learner text,p_manifest text,p_course text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE vertical text;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin')
    OR COALESCE(public.business_actor_role(p_company,p_learner),'') NOT IN ('owner','admin','member') THEN
  RAISE EXCEPTION 'Academy assignment denied' USING ERRCODE='42501';
 END IF;
 SELECT min(vertical_id) INTO vertical FROM public.academy_publication_placements
 WHERE manifest_sha256=p_manifest AND course_id=p_course
 HAVING count(DISTINCT vertical_id)=1;
 IF vertical IS NULL THEN RAISE EXCEPTION 'Unknown published Academy course' USING ERRCODE='22023'; END IF;
 INSERT INTO public.academy_enrolments(company_id,learner_id,course_id,vertical_id,assigned_by)
 VALUES(p_company,p_learner,p_course,vertical,p_actor)
 ON CONFLICT (company_id,learner_id,course_id) DO NOTHING;
 -- Never silently reactivate a cancelled or completed enrolment.
 RETURN EXISTS(SELECT 1 FROM public.academy_enrolments WHERE company_id=p_company AND learner_id=p_learner AND course_id=p_course AND vertical_id=vertical AND status='ACTIVE');
END $fn$;
REVOKE ALL ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) TO desk_app;
-- A narrow metadata-only projection of the current publication. Raw bodies,
-- assessment keys and foreign learner records remain inaccessible.
CREATE OR REPLACE FUNCTION public.academy_revision_metadata(p_manifest text)
RETURNS TABLE(revision_id text,lesson_id text,course_id text,vertical_id text,has_check boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.id,r.lesson_id,p.course_id,p.vertical_id,
 CASE WHEN jsonb_typeof(r.body->'knowledgeChecks')='array' THEN jsonb_array_length(r.body->'knowledgeChecks')>0 ELSE false END
 FROM public.academy_publication_placements p JOIN public.academy_lesson_revisions r ON r.id=p.revision_id
 WHERE p.manifest_sha256=p_manifest
$fn$;
REVOKE ALL ON FUNCTION public.academy_revision_metadata(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_revision_metadata(text) TO desk_app;
COMMIT;
 AND course_id <> 'handyman'),
  vertical_id text NOT NULL CHECK (vertical_id ~ '^[a-z][a-z0-9_-]{0,63}),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
  assigned_by varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,learner_id,course_id)
);
CREATE TABLE IF NOT EXISTS public.academy_learner_progress (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  best_verified_score integer CHECK (best_verified_score BETWEEN 0 AND 100),
  last_viewed_at timestamptz,
  PRIMARY KEY (company_id,learner_id,revision_id)
);
CREATE TABLE IF NOT EXISTS public.academy_assessment_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('knowledge_check','practical')),
  status text NOT NULL CHECK (status IN ('in_progress','submitted','signed_off')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS academy_open_assessments_lookup ON public.academy_assessment_sessions(company_id,learner_id) WHERE status='in_progress';
DO $rls$
DECLARE t text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'Academy requires restricted desk_app';
 END IF;
 FOREACH t IN ARRAY ARRAY['academy_enrolments','academy_learner_progress','academy_assessment_sessions'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
   EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
   EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
   EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
 END LOOP;
END $rls$;
-- The only enrolment write granted to desk_app checks current actor and learner
-- membership plus exact published placement; no self-enrolment or score grant.
CREATE OR REPLACE FUNCTION public.academy_assign_course(p_company uuid,p_actor text,p_learner text,p_manifest text,p_course text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE vertical text;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin')
    OR COALESCE(public.business_actor_role(p_company,p_learner),'') NOT IN ('owner','admin','member') THEN
  RAISE EXCEPTION 'Academy assignment denied' USING ERRCODE='42501';
 END IF;
 SELECT min(vertical_id) INTO vertical FROM public.academy_publication_placements
 WHERE manifest_sha256=p_manifest AND course_id=p_course
 HAVING count(DISTINCT vertical_id)=1;
 IF vertical IS NULL THEN RAISE EXCEPTION 'Unknown published Academy course' USING ERRCODE='22023'; END IF;
 INSERT INTO public.academy_enrolments(company_id,learner_id,course_id,vertical_id,assigned_by)
 VALUES(p_company,p_learner,p_course,vertical,p_actor)
 ON CONFLICT (company_id,learner_id,course_id) DO NOTHING;
 -- Never silently reactivate a cancelled or completed enrolment.
 RETURN EXISTS(SELECT 1 FROM public.academy_enrolments WHERE company_id=p_company AND learner_id=p_learner AND course_id=p_course AND vertical_id=vertical AND status='ACTIVE');
END $fn$;
REVOKE ALL ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) TO desk_app;
-- A narrow metadata-only projection of the current publication. Raw bodies,
-- assessment keys and foreign learner records remain inaccessible.
CREATE OR REPLACE FUNCTION public.academy_revision_metadata(p_manifest text)
RETURNS TABLE(revision_id text,lesson_id text,course_id text,vertical_id text,has_check boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.id,r.lesson_id,p.course_id,p.vertical_id,
 CASE WHEN jsonb_typeof(r.body->'knowledgeChecks')='array' THEN jsonb_array_length(r.body->'knowledgeChecks')>0 ELSE false END
 FROM public.academy_publication_placements p JOIN public.academy_lesson_revisions r ON r.id=p.revision_id
 WHERE p.manifest_sha256=p_manifest
$fn$;
REVOKE ALL ON FUNCTION public.academy_revision_metadata(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_revision_metadata(text) TO desk_app;
COMMIT;
),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
  assigned_by varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,learner_id,course_id)
);
CREATE TABLE IF NOT EXISTS public.academy_learner_progress (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  best_verified_score integer CHECK (best_verified_score BETWEEN 0 AND 100),
  last_viewed_at timestamptz,
  PRIMARY KEY (company_id,learner_id,revision_id)
);
CREATE TABLE IF NOT EXISTS public.academy_assessment_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('knowledge_check','practical')),
  status text NOT NULL CHECK (status IN ('in_progress','submitted','signed_off')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS academy_open_assessments_lookup ON public.academy_assessment_sessions(company_id,learner_id) WHERE status='in_progress';
DO $rls$
DECLARE t text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'Academy requires restricted desk_app';
 END IF;
 FOREACH t IN ARRAY ARRAY['academy_enrolments','academy_learner_progress','academy_assessment_sessions'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
   EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
   EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
   EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
 END LOOP;
END $rls$;
-- The only enrolment write granted to desk_app checks current actor and learner
-- membership plus exact published placement; no self-enrolment or score grant.
CREATE OR REPLACE FUNCTION public.academy_assign_course(p_company uuid,p_actor text,p_learner text,p_manifest text,p_course text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE vertical text;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin')
    OR COALESCE(public.business_actor_role(p_company,p_learner),'') NOT IN ('owner','admin','member') THEN
  RAISE EXCEPTION 'Academy assignment denied' USING ERRCODE='42501';
 END IF;
 SELECT min(vertical_id) INTO vertical FROM public.academy_publication_placements
 WHERE manifest_sha256=p_manifest AND course_id=p_course
 HAVING count(DISTINCT vertical_id)=1;
 IF vertical IS NULL THEN RAISE EXCEPTION 'Unknown published Academy course' USING ERRCODE='22023'; END IF;
 INSERT INTO public.academy_enrolments(company_id,learner_id,course_id,vertical_id,assigned_by)
 VALUES(p_company,p_learner,p_course,vertical,p_actor)
 ON CONFLICT (company_id,learner_id,course_id) DO NOTHING;
 -- Never silently reactivate a cancelled or completed enrolment.
 RETURN EXISTS(SELECT 1 FROM public.academy_enrolments WHERE company_id=p_company AND learner_id=p_learner AND course_id=p_course AND vertical_id=vertical AND status='ACTIVE');
END $fn$;
REVOKE ALL ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) TO desk_app;
-- A narrow metadata-only projection of the current publication. Raw bodies,
-- assessment keys and foreign learner records remain inaccessible.
CREATE OR REPLACE FUNCTION public.academy_revision_metadata(p_manifest text)
RETURNS TABLE(revision_id text,lesson_id text,course_id text,vertical_id text,has_check boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.id,r.lesson_id,p.course_id,p.vertical_id,
 CASE WHEN jsonb_typeof(r.body->'knowledgeChecks')='array' THEN jsonb_array_length(r.body->'knowledgeChecks')>0 ELSE false END
 FROM public.academy_publication_placements p JOIN public.academy_lesson_revisions r ON r.id=p.revision_id
 WHERE p.manifest_sha256=p_manifest
$fn$;
REVOKE ALL ON FUNCTION public.academy_revision_metadata(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_revision_metadata(text) TO desk_app;
COMMIT;
 AND course_id <> 'handyman'),
  vertical_id text NOT NULL CHECK (vertical_id ~ '^[a-z][a-z0-9_-]{0,63}),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
  assigned_by varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,learner_id,course_id)
);
CREATE TABLE IF NOT EXISTS public.academy_learner_progress (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  best_verified_score integer CHECK (best_verified_score BETWEEN 0 AND 100),
  last_viewed_at timestamptz,
  PRIMARY KEY (company_id,learner_id,revision_id)
);
CREATE TABLE IF NOT EXISTS public.academy_assessment_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  learner_id varchar NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revision_id text NOT NULL REFERENCES public.academy_lesson_revisions(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('knowledge_check','practical')),
  status text NOT NULL CHECK (status IN ('in_progress','submitted','signed_off')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS academy_open_assessments_lookup ON public.academy_assessment_sessions(company_id,learner_id) WHERE status='in_progress';
DO $rls$
DECLARE t text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'Academy requires restricted desk_app';
 END IF;
 FOREACH t IN ARRAY ARRAY['academy_enrolments','academy_learner_progress','academy_assessment_sessions'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
   EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
   EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
   EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
 END LOOP;
END $rls$;
-- The only enrolment write granted to desk_app checks current actor and learner
-- membership plus exact published placement; no self-enrolment or score grant.
CREATE OR REPLACE FUNCTION public.academy_assign_course(p_company uuid,p_actor text,p_learner text,p_manifest text,p_course text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE vertical text;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin')
    OR COALESCE(public.business_actor_role(p_company,p_learner),'') NOT IN ('owner','admin','member') THEN
  RAISE EXCEPTION 'Academy assignment denied' USING ERRCODE='42501';
 END IF;
 SELECT min(vertical_id) INTO vertical FROM public.academy_publication_placements
 WHERE manifest_sha256=p_manifest AND course_id=p_course
 HAVING count(DISTINCT vertical_id)=1;
 IF vertical IS NULL THEN RAISE EXCEPTION 'Unknown published Academy course' USING ERRCODE='22023'; END IF;
 INSERT INTO public.academy_enrolments(company_id,learner_id,course_id,vertical_id,assigned_by)
 VALUES(p_company,p_learner,p_course,vertical,p_actor)
 ON CONFLICT (company_id,learner_id,course_id) DO NOTHING;
 -- Never silently reactivate a cancelled or completed enrolment.
 RETURN EXISTS(SELECT 1 FROM public.academy_enrolments WHERE company_id=p_company AND learner_id=p_learner AND course_id=p_course AND vertical_id=vertical AND status='ACTIVE');
END $fn$;
REVOKE ALL ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_assign_course(uuid,text,text,text,text) TO desk_app;
-- A narrow metadata-only projection of the current publication. Raw bodies,
-- assessment keys and foreign learner records remain inaccessible.
CREATE OR REPLACE FUNCTION public.academy_revision_metadata(p_manifest text)
RETURNS TABLE(revision_id text,lesson_id text,course_id text,vertical_id text,has_check boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.id,r.lesson_id,p.course_id,p.vertical_id,
 CASE WHEN jsonb_typeof(r.body->'knowledgeChecks')='array' THEN jsonb_array_length(r.body->'knowledgeChecks')>0 ELSE false END
 FROM public.academy_publication_placements p JOIN public.academy_lesson_revisions r ON r.id=p.revision_id
 WHERE p.manifest_sha256=p_manifest
$fn$;
REVOKE ALL ON FUNCTION public.academy_revision_metadata(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.academy_revision_metadata(text) TO desk_app;
COMMIT;
