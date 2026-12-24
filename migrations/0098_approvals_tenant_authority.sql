-- 0098: 0010b created these tables; 0031 omitted their tenant boundary.
-- Appended after the shipped 0097 without changing any earlier SQL or journal entry.
-- Canonical approval service writes are unchanged: approvals insert/update only,
-- approval_rules insert/update/delete. Dashboard reads never receive params/context.
BEGIN;
DO $authority$
BEGIN
 IF to_regclass('public.approvals') IS NULL OR to_regclass('public.approval_rules') IS NULL
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 THEN RAISE EXCEPTION 'approval tenant authority prerequisites unavailable'; END IF;
 IF EXISTS (SELECT FROM pg_class WHERE oid IN ('public.approvals'::regclass,'public.approval_rules'::regclass)
    AND relowner='desk_app'::regrole) THEN RAISE EXCEPTION 'restricted role owns approval table'; END IF;
 -- Existing unexpected policies must be reviewed rather than silently combined.
 IF EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename IN ('approvals','approval_rules')
   AND policyname NOT IN ('approvals_tenant_boundary','approval_rules_tenant_boundary'))
 THEN RAISE EXCEPTION 'unexpected approval tenant policy'; END IF;
END $authority$;
ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_rules ENABLE ROW LEVEL SECURITY;
-- Existing canonical approval service has already moved every table access to
-- withTenant. Do not preserve an unrestricted application-owner policy.
ALTER TABLE public.approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.approval_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approvals_tenant_boundary ON public.approvals;
CREATE POLICY approvals_tenant_boundary ON public.approvals FOR ALL TO desk_app
 USING (company_id = nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id = nullif(current_setting('app.company_id',true),'')::uuid);
DROP POLICY IF EXISTS approval_rules_tenant_boundary ON public.approval_rules;
CREATE POLICY approval_rules_tenant_boundary ON public.approval_rules FOR ALL TO desk_app
 USING (company_id = nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id = nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.approvals,public.approval_rules FROM PUBLIC,desk_app;
GRANT SELECT,INSERT,UPDATE ON public.approvals TO desk_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.approval_rules TO desk_app;
COMMIT;
