-- #1153 candidate only; DO NOT apply, number or register until the
-- migration owner reconciles #1145, schema, runner, audit allowlist and tenancy inventory.
-- Canonical serialized asset authority, including vehicles for #1154.
BEGIN;
DO $guard$ BEGIN
 IF to_regclass('public.companies') IS NULL OR NOT EXISTS
 (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 THEN RAISE EXCEPTION 'Canonical asset boundary prerequisites missing'; END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.business_assets (
 id uuid NOT NULL,
 company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
 asset_type text NOT NULL CHECK(asset_type IN ('equipment','vehicle','tool','ppe_reusable','container','other')),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 200 AND name !~ '[[:cntrl:]]'),
 serial_number text CHECK(serial_number IS NULL OR (length(btrim(serial_number)) BETWEEN 1 AND 128 AND serial_number !~ '[[:cntrl:]]')),
 condition_state text NOT NULL CHECK(condition_state IN ('unknown','new','good','fair','poor','damaged','unserviceable')),
 lifecycle_state text NOT NULL CHECK(lifecycle_state IN ('registered','available','assigned','in_service','maintenance_due','under_maintenance','damaged','lost','retired')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id)
);
CREATE INDEX IF NOT EXISTS business_assets_list_idx ON public.business_assets(company_id,name,id);
CREATE UNIQUE INDEX IF NOT EXISTS business_assets_serial_uidx ON public.business_assets(company_id,lower(serial_number)) WHERE serial_number IS NOT NULL;
ALTER TABLE public.business_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_assets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS business_assets_tenant_boundary ON public.business_assets;
CREATE POLICY business_assets_tenant_boundary ON public.business_assets FOR ALL TO desk_app
 USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.business_assets FROM PUBLIC,desk_app;
GRANT SELECT,INSERT ON public.business_assets TO desk_app;
GRANT UPDATE(condition_state,lifecycle_state,version,updated_at) ON public.business_assets TO desk_app;
-- Before promotion, extend the current canonical business_append_audit allowlist
-- with business.asset.register and business.asset.condition, add schema/registry
-- and integration tests; DO NOT bypass that function or apply this draft alone.
-- Roll-forward/disable path must preserve business asset rows.
COMMIT;
