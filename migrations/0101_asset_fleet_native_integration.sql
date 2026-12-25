-- #1153/#1154: combined native asset custody and fleet configuration, after 0100.
-- Feature flags remain default-off; registry entry is not activation.
BEGIN;
DO $role$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Native asset custody requires restricted desk_app';
 END IF;
END $role$;
ALTER TABLE public.business_vehicle_schedules ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK(version>0), ADD COLUMN IF NOT EXISTS last_command_id uuid;
ALTER TABLE public.business_vehicle_renewals ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK(version>0), ADD COLUMN IF NOT EXISTS last_command_id uuid;
GRANT INSERT(company_id,asset_id,service_type,interval_km,interval_months,active,last_command_id) ON public.business_vehicle_schedules TO desk_app;
GRANT UPDATE(interval_km,interval_months,active,version,last_command_id) ON public.business_vehicle_schedules TO desk_app;
GRANT INSERT(company_id,asset_id,renewal_type,due_on,active,last_command_id) ON public.business_vehicle_renewals TO desk_app;
GRANT UPDATE(due_on,active,version,last_command_id) ON public.business_vehicle_renewals TO desk_app;
CREATE TABLE IF NOT EXISTS public.business_asset_custody (
 company_id uuid NOT NULL, id uuid NOT NULL, asset_id uuid NOT NULL,
 work_order_id uuid NOT NULL, visit_id uuid,
 issue_version integer NOT NULL CHECK(issue_version BETWEEN 1 AND 2147483645),
 issued_at timestamptz NOT NULL DEFAULT now(),
 return_command_id uuid, return_version integer,
 return_condition text CHECK(return_condition IN ('unknown','new','good','fair','poor','damaged','unserviceable')),
 returned_at timestamptz,
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,asset_id) REFERENCES public.business_assets(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,work_order_id) REFERENCES public.work_orders(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,visit_id) REFERENCES public.visits(company_id,id) ON DELETE RESTRICT,
 CHECK((return_command_id IS NULL AND return_version IS NULL AND return_condition IS NULL AND returned_at IS NULL)
 OR (return_command_id IS NOT NULL AND return_version IS NOT NULL AND return_version=issue_version+1 AND return_condition IS NOT NULL AND returned_at IS NOT NULL AND returned_at>=issued_at))
);
CREATE UNIQUE INDEX IF NOT EXISTS asset_custody_active_uidx ON public.business_asset_custody(company_id,asset_id) WHERE returned_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS asset_custody_return_uidx ON public.business_asset_custody(company_id,return_command_id) WHERE return_command_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS asset_custody_history_idx ON public.business_asset_custody(company_id,asset_id,issued_at DESC,id);
ALTER TABLE public.business_asset_custody ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_asset_custody FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asset_custody_tenant ON public.business_asset_custody;
CREATE POLICY asset_custody_tenant ON public.business_asset_custody FOR ALL TO desk_app
 USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.business_asset_custody FROM PUBLIC,desk_app;
GRANT SELECT ON public.business_asset_custody TO desk_app;
GRANT INSERT(company_id,id,asset_id,work_order_id,visit_id,issue_version) ON public.business_asset_custody TO desk_app;
GRANT UPDATE(return_command_id,return_version,return_condition,returned_at) ON public.business_asset_custody TO desk_app;
-- Exact column write authority. Check effective permissions (including
-- inherited role/PUBLIC grants), not merely this migration's direct ACLs.
DO $privileges$
DECLARE t text; qualified text; col text; insert_cols text[]; update_cols text[];
BEGIN
  FOREACH t IN ARRAY ARRAY['business_asset_custody','business_vehicle_schedules','business_vehicle_renewals'] LOOP
    qualified:='public.'||t;
    IF has_table_privilege('desk_app',qualified,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_table_privilege('desk_app',qualified,'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,DELETE WITH GRANT OPTION,TRUNCATE WITH GRANT OPTION,REFERENCES WITH GRANT OPTION,TRIGGER WITH GRANT OPTION')
      OR NOT has_table_privilege('desk_app',qualified,'SELECT') THEN
      RAISE EXCEPTION 'Unexpected broad desk_app asset configuration privileges: %',t;
    END IF;
    IF t='business_asset_custody' THEN
      insert_cols:=ARRAY['company_id','id','asset_id','work_order_id','visit_id','issue_version'];
      update_cols:=ARRAY['return_command_id','return_version','return_condition','returned_at'];
    ELSIF t='business_vehicle_schedules' THEN
      insert_cols:=ARRAY['company_id','asset_id','service_type','interval_km','interval_months','active','last_command_id'];
      update_cols:=ARRAY['interval_km','interval_months','active','version','last_command_id'];
    ELSE
      insert_cols:=ARRAY['company_id','asset_id','renewal_type','due_on','active','last_command_id'];
      update_cols:=ARRAY['due_on','active','version','last_command_id'];
    END IF;
    FOR col IN SELECT attname::text FROM pg_catalog.pg_attribute
      WHERE attrelid=qualified::regclass AND attnum>0 AND NOT attisdropped LOOP
      IF has_column_privilege('desk_app',qualified,col,'INSERT') IS DISTINCT FROM (col=ANY(insert_cols))
        OR has_column_privilege('desk_app',qualified,col,'UPDATE') IS DISTINCT FROM (col=ANY(update_cols))
        OR has_column_privilege('desk_app',qualified,col,'REFERENCES')
        OR has_column_privilege('desk_app',qualified,col,'SELECT WITH GRANT OPTION')
        OR has_column_privilege('desk_app',qualified,col,'INSERT WITH GRANT OPTION')
        OR has_column_privilege('desk_app',qualified,col,'UPDATE WITH GRANT OPTION')
        OR has_column_privilege('desk_app',qualified,col,'REFERENCES WITH GRANT OPTION') THEN
        RAISE EXCEPTION 'Unexpected desk_app asset configuration column privileges: %.%',t,col;
      END IF;
    END LOOP;
  END LOOP;
END $privileges$;
-- AFTER triggers run only for committed insert/update candidates, never a skipped ON CONFLICT.
-- Existing asset row is the sole lifecycle authority. Any failure rolls back the entire command.
CREATE OR REPLACE FUNCTION public.apply_asset_custody() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE job_status text; visit_status text; next_state text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.returned_at IS NOT NULL THEN RAISE EXCEPTION 'New custody must be active' USING ERRCODE='23514'; END IF;
  SELECT status INTO job_status FROM public.work_orders WHERE company_id=NEW.company_id AND id=NEW.work_order_id FOR UPDATE;
  IF NOT FOUND OR job_status NOT IN ('scheduled','in_progress') THEN RAISE EXCEPTION 'Open job required' USING ERRCODE='23514'; END IF;
  IF NEW.visit_id IS NOT NULL THEN
   SELECT status INTO visit_status FROM public.visits WHERE company_id=NEW.company_id AND id=NEW.visit_id AND work_order_id=NEW.work_order_id FOR UPDATE;
   IF NOT FOUND OR visit_status NOT IN ('scheduled','arrived','in_progress') THEN RAISE EXCEPTION 'Matching open visit required' USING ERRCODE='23514'; END IF;
  END IF;
  UPDATE public.business_assets SET lifecycle_state='assigned',version=version+1,updated_at=now()
  WHERE company_id=NEW.company_id AND id=NEW.asset_id AND asset_type IN ('equipment','tool') AND lifecycle_state IN ('registered','available') AND condition_state IN ('new','good','fair') AND version=NEW.issue_version;
 ELSE
  IF (NEW.company_id,NEW.id,NEW.asset_id,NEW.work_order_id,NEW.visit_id,NEW.issue_version,NEW.issued_at)
   IS DISTINCT FROM (OLD.company_id,OLD.id,OLD.asset_id,OLD.work_order_id,OLD.visit_id,OLD.issue_version,OLD.issued_at)
   OR OLD.returned_at IS NOT NULL OR NEW.returned_at IS NULL THEN RAISE EXCEPTION 'Custody evidence immutable' USING ERRCODE='23514'; END IF;
  next_state:=CASE WHEN NEW.return_condition IN ('new','good','fair') THEN 'available' WHEN NEW.return_condition='damaged' THEN 'damaged' ELSE 'under_maintenance' END;
  UPDATE public.business_assets SET lifecycle_state=next_state,condition_state=NEW.return_condition,version=version+1,updated_at=now()
  WHERE company_id=NEW.company_id AND id=NEW.asset_id AND asset_type IN ('equipment','tool') AND lifecycle_state='assigned' AND version=NEW.return_version;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Asset custody revision conflict' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.apply_asset_custody() FROM PUBLIC;
DROP TRIGGER IF EXISTS asset_custody_apply ON public.business_asset_custody;
CREATE TRIGGER asset_custody_apply AFTER INSERT OR UPDATE ON public.business_asset_custody FOR EACH ROW EXECUTE FUNCTION public.apply_asset_custody();
-- Existing serialized asset row remains the authority; custody changes must agree with its active row.
-- Reject incompatible historical rows rather than inventing possession or releasing them.
DO $custody_preflight$ BEGIN
 IF EXISTS(SELECT 1 FROM public.business_assets a WHERE a.asset_type IN ('equipment','tool') AND a.lifecycle_state='assigned' AND NOT EXISTS(SELECT 1 FROM public.business_asset_custody c WHERE c.company_id=a.company_id AND c.asset_id=a.id AND c.returned_at IS NULL AND c.issue_version+1=a.version)) THEN RAISE EXCEPTION 'Existing equipment assignments require reconciliation before custody migration' USING ERRCODE='23514'; END IF;
END $custody_preflight$;
CREATE OR REPLACE FUNCTION public.guard_asset_custody_state() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE active_version integer;
BEGIN
 IF NEW.asset_type NOT IN ('equipment','tool') THEN RETURN NEW; END IF;
 SELECT issue_version+1 INTO active_version FROM public.business_asset_custody WHERE company_id=NEW.company_id AND asset_id=NEW.id AND returned_at IS NULL;
 IF FOUND THEN
  IF NEW.lifecycle_state<>'assigned' OR NEW.version<>active_version OR NEW.condition_state NOT IN ('new','good','fair') THEN RAISE EXCEPTION 'Active equipment custody must be returned before changing assignment' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.lifecycle_state='assigned' AND NEW.condition_state IS DISTINCT FROM OLD.condition_state THEN RAISE EXCEPTION 'Record condition through equipment return' USING ERRCODE='23514'; END IF;
 ELSIF NEW.lifecycle_state='assigned' THEN RAISE EXCEPTION 'Equipment assignment requires active custody' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_asset_custody_state() FROM PUBLIC;
DROP TRIGGER IF EXISTS asset_custody_state_guard ON public.business_assets;
CREATE TRIGGER asset_custody_state_guard BEFORE INSERT OR UPDATE ON public.business_assets FOR EACH ROW EXECUTE FUNCTION public.guard_asset_custody_state();
-- Preserve all canonical 0097 audit actions, plus the four new commands.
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
  WHEN 'business.payment.reverse' THEN 'service_invoice_payment_reversal'
  WHEN 'business.invoice.share' THEN 'service_invoice_share_link'
  WHEN 'business.invoice.share_revoke' THEN 'service_invoice_share_link'
  WHEN 'business.asset.register' THEN 'business_asset'
  WHEN 'business.asset.condition' THEN 'business_asset'
  WHEN 'business.fleet.fuel.record' THEN 'business_vehicle_fuel'
  WHEN 'business.fleet.service.record' THEN 'business_vehicle_service'
  WHEN 'business.fleet.schedule.configure' THEN 'business_asset'
  WHEN 'business.fleet.renewal.configure' THEN 'business_asset'
  WHEN 'business.asset.custody.issue' THEN 'business_asset_custody'
  WHEN 'business.asset.custody.return' THEN 'business_asset_custody'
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
