-- #1407/#1424: durable internal API visit creation receipts, after 0099.
-- Receipts are immutable tombstones; only the company lifecycle may remove them.
BEGIN;
DO $role$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'API visit creation receipts require restricted desk_app';
 END IF;
END $role$;
CREATE TABLE IF NOT EXISTS public.api_v1_visit_creation_receipts (
 company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
 idempotency_key uuid NOT NULL,
 job_id uuid NOT NULL,
 visit_id uuid NOT NULL,
 request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 visit_created_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,idempotency_key),
 UNIQUE(company_id,visit_id)
);
ALTER TABLE public.api_v1_visit_creation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_v1_visit_creation_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_v1_visit_creation_receipts FROM PUBLIC,desk_app;
GRANT SELECT,INSERT ON public.api_v1_visit_creation_receipts TO desk_app;
DROP POLICY IF EXISTS api_v1_visit_receipt_read ON public.api_v1_visit_creation_receipts;
CREATE POLICY api_v1_visit_receipt_read ON public.api_v1_visit_creation_receipts FOR SELECT TO desk_app
 USING(company_id=NULLIF(current_setting('app.company_id',true),'')::uuid);
DROP POLICY IF EXISTS api_v1_visit_receipt_insert ON public.api_v1_visit_creation_receipts;
CREATE POLICY api_v1_visit_receipt_insert ON public.api_v1_visit_creation_receipts FOR INSERT TO desk_app
 WITH CHECK(company_id=NULLIF(current_setting('app.company_id',true),'')::uuid);
DO $privileges$
BEGIN
 IF has_table_privilege('desk_app','public.api_v1_visit_creation_receipts','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
  RAISE EXCEPTION 'Unexpected broad desk_app API visit receipt privileges';
 END IF;
END $privileges$;
COMMIT;
