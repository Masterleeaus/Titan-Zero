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
COMMIT;
