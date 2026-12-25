-- 0101 empty-only rollback. No custody, configuration or related audit history may be erased.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.business_assets,public.business_asset_custody,public.business_vehicle_schedules,public.business_vehicle_renewals,public.audit_logs IN ACCESS EXCLUSIVE MODE;
DO $floor$ BEGIN
 IF EXISTS(SELECT 1 FROM public.business_asset_custody)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_schedules)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_renewals)
 OR EXISTS(SELECT 1 FROM public.audit_logs WHERE action IN ('business.asset.custody.issue','business.asset.custody.return','business.fleet.schedule.configure','business.fleet.renewal.configure')) THEN
  RAISE EXCEPTION 'Asset custody and fleet configuration down refused, nothing was dropped: records or audit evidence exist' USING ERRCODE='55000';
 END IF;
END $floor$;
-- Remove only the new application write privileges. The 0082 read grants remain intact.
REVOKE INSERT(company_id,asset_id,service_type,interval_km,interval_months,active,last_command_id) ON public.business_vehicle_schedules FROM desk_app;
REVOKE UPDATE(interval_km,interval_months,active,version,last_command_id) ON public.business_vehicle_schedules FROM desk_app;
REVOKE INSERT(company_id,asset_id,renewal_type,due_on,active,last_command_id) ON public.business_vehicle_renewals FROM desk_app;
REVOKE UPDATE(due_on,active,version,last_command_id) ON public.business_vehicle_renewals FROM desk_app;
DROP TRIGGER IF EXISTS asset_custody_state_guard ON public.business_assets;
DROP TABLE public.business_asset_custody;
DROP FUNCTION IF EXISTS public.guard_asset_custody_state();
DROP FUNCTION IF EXISTS public.apply_asset_custody();
ALTER TABLE public.business_vehicle_schedules DROP COLUMN version, DROP COLUMN last_command_id;
ALTER TABLE public.business_vehicle_renewals DROP COLUMN version, DROP COLUMN last_command_id;
-- Restore exactly the previous canonical audit allowlist, including payment reversals.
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
