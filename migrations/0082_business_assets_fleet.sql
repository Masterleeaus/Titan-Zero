-- #1153 and #1154: serialized business asset register and vehicle fuel/service logs
-- (promoted from candidates on owner request, 20 Dec 2026).
-- Routes stay off until BUSINESS_ASSETS_ENABLED=true (assets) and also BUSINESS_FLEET_ENABLED=true (fleet).
-- Extends the canonical business_append_audit allowlist (last defined in 0068) with the four asset and fleet actions.
-- No app update/delete privileges on captured fuel/service logs. No background worker, expense linkage or payments.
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
-- Canonical audit receipts for asset and fleet writes (same body as 0068 plus four actions).
CREATE OR REPLACE FUNCTION public.business_append_audit(p_company uuid,p_actor text,p_action text,p_resource uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE actor_role text; resource_type text;
BEGIN
 actor_role:=public.business_actor_role(p_company,p_actor);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin') THEN
  RAISE EXCEPTION 'Business action denied' USING ERRCODE='42501';
 END IF;
 resource_type:=CASE p_action
  WHEN 'business.service.create' THEN 'business_service'
  WHEN 'business.service.replace' THEN 'business_service'
  WHEN 'business.quote.create' THEN 'estimate'
  WHEN 'business.quote.transition' THEN 'estimate'
  WHEN 'business.job.create' THEN 'work_order'
  WHEN 'business.job.transition' THEN 'work_order'
  WHEN 'business.job.cost_assessment' THEN 'work_order'
  WHEN 'business.job.competency_requirement' THEN 'work_order'
  WHEN 'business.credential.issue' THEN 'staff_credential'
  WHEN 'business.credential.revoke' THEN 'staff_credential'
  WHEN 'business.visit.create' THEN 'visit'
  WHEN 'business.visit.assign' THEN 'visit'
  WHEN 'business.visit.transition' THEN 'visit'
  WHEN 'business.invoice.create' THEN 'service_invoice'
  WHEN 'business.invoice.transition' THEN 'service_invoice'
  WHEN 'business.payment.record' THEN 'service_invoice_payment'
  WHEN 'business.asset.register' THEN 'business_asset'
  WHEN 'business.asset.condition' THEN 'business_asset'
  WHEN 'business.fleet.fuel.record' THEN 'business_vehicle_fuel'
  WHEN 'business.fleet.service.record' THEN 'business_vehicle_service'
  ELSE NULL END;
 IF resource_type IS NULL OR p_resource IS NULL THEN
  RAISE EXCEPTION 'Invalid business audit receipt' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,p_action,resource_type,p_resource::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_audit(uuid,text,text,uuid) TO desk_app;
COMMIT;
