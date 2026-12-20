-- #1154 candidate; DO NOT APPLY until #1153 asset table, migration registry,
-- audit actions, schema, and PostgreSQL integration tests are reconciled.
BEGIN;
DO $guard$ BEGIN
 IF to_regclass('public.business_assets') IS NULL OR NOT EXISTS
 (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 THEN RAISE EXCEPTION 'Canonical asset boundary prerequisites missing'; END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.business_vehicle_fuel (
 company_id uuid NOT NULL, asset_id uuid NOT NULL, id uuid NOT NULL,
 filled_at timestamptz NOT NULL, odometer_km integer CHECK(odometer_km BETWEEN 0 AND 10000000),
 fuel_ml integer NOT NULL CHECK(fuel_ml BETWEEN 1 AND 1000000),
 full_tank boolean NOT NULL, odometer_suspect boolean NOT NULL,
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,asset_id) REFERENCES public.business_assets(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS business_vehicle_fuel_history_idx ON public.business_vehicle_fuel(company_id,asset_id,filled_at DESC,id);
CREATE TABLE IF NOT EXISTS public.business_vehicle_service (
 company_id uuid NOT NULL, asset_id uuid NOT NULL, id uuid NOT NULL,
 serviced_on date NOT NULL, service_type text NOT NULL CHECK(service_type ~ '^[a-z][a-z0-9_]{0,63}$'),
 odometer_km integer CHECK(odometer_km BETWEEN 0 AND 10000000), odometer_suspect boolean NOT NULL,
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,asset_id) REFERENCES public.business_assets(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS business_vehicle_service_history_idx ON public.business_vehicle_service(company_id,asset_id,service_type,serviced_on DESC);
CREATE TABLE IF NOT EXISTS public.business_vehicle_schedules (
 company_id uuid NOT NULL, asset_id uuid NOT NULL,
 service_type text NOT NULL CHECK(service_type ~ '^[a-z][a-z0-9_]{0,63}$'),
 interval_km integer CHECK(interval_km BETWEEN 1 AND 1000000),
 interval_months integer CHECK(interval_months BETWEEN 1 AND 120),
 active boolean NOT NULL DEFAULT true,
 CHECK(interval_km IS NOT NULL OR interval_months IS NOT NULL),
 PRIMARY KEY(company_id,asset_id,service_type),
 FOREIGN KEY(company_id,asset_id) REFERENCES public.business_assets(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS public.business_vehicle_renewals (
 company_id uuid NOT NULL, asset_id uuid NOT NULL,
 renewal_type text NOT NULL CHECK(renewal_type ~ '^[a-z][a-z0-9_]{0,63}$'),
 due_on date NOT NULL, active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(company_id,asset_id,renewal_type),
 FOREIGN KEY(company_id,asset_id) REFERENCES public.business_assets(company_id,id) ON DELETE RESTRICT
);
-- Never allow non-vehicle assets to receive fleet rows, even through direct SQL.
CREATE OR REPLACE FUNCTION public.require_business_vehicle_asset() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.business_assets WHERE company_id=NEW.company_id AND id=NEW.asset_id AND asset_type='vehicle')
 THEN RAISE EXCEPTION 'Vehicle asset required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.require_business_vehicle_asset() FROM PUBLIC;
DO $rls$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['business_vehicle_fuel','business_vehicle_service','business_vehicle_schedules','business_vehicle_renewals'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
  EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
  EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
  EXECUTE format('DROP TRIGGER IF EXISTS require_vehicle_asset ON public.%I',t);
  EXECUTE format('CREATE TRIGGER require_vehicle_asset BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.require_business_vehicle_asset()',t);
 END LOOP;
 GRANT INSERT ON public.business_vehicle_fuel,public.business_vehicle_service TO desk_app;
END $rls$;
-- No app update/delete privileges on captured logs. Schedule and renewal
-- authoring, expense linkage, and append-audit action allowlist are separate
-- activation requirements. No background worker or automatic payments.
COMMIT;
