-- #1161 candidate only; current business_services remains rate authority.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'Cleaning scope requires restricted desk_app'; END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.cleaning_scope_revisions(
 id uuid PRIMARY KEY, company_id uuid NOT NULL, service_id uuid NOT NULL,
 template_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 service_version integer NOT NULL CHECK(service_version>0),
 actor_id text NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 255),
 config jsonb NOT NULL CHECK(jsonb_typeof(config)='object' AND octet_length(config::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,service_id,template_id,version),
 FOREIGN KEY(company_id,service_id) REFERENCES public.business_services(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS cleaning_scope_latest_idx ON public.cleaning_scope_revisions(company_id,service_id,template_id,version DESC);
ALTER TABLE public.cleaning_scope_revisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cleaning_scope_tenant ON public.cleaning_scope_revisions;
CREATE POLICY cleaning_scope_tenant ON public.cleaning_scope_revisions TO desk_app USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid) WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.cleaning_scope_revisions FROM PUBLIC,desk_app;
GRANT SELECT,INSERT ON public.cleaning_scope_revisions TO desk_app;
CREATE OR REPLACE FUNCTION public.business_append_cleaning_scope_audit(p_company uuid,p_actor text,p_revision uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'')<>'owner' OR NOT EXISTS(SELECT 1 FROM public.cleaning_scope_revisions WHERE company_id=p_company AND id=p_revision AND actor_id=p_actor) THEN RAISE EXCEPTION 'Cleaning scope denied' USING ERRCODE='42501'; END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,'business.cleaning_scope.revision','cleaning_scope_revisions',p_revision::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_cleaning_scope_audit(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_cleaning_scope_audit(uuid,text,uuid) TO desk_app;
COMMIT;
