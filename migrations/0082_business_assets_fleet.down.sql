-- 0082 rollback restores the 0068 audit allowlist and drops the asset and fleet tables only when they are empty.
-- Business asset and vehicle evidence is never discarded by rollback.
BEGIN;
SET LOCAL row_security=off;
LOCK TABLE public.business_vehicle_fuel,public.business_vehicle_service,public.business_vehicle_schedules,public.business_vehicle_renewals,public.business_assets IN ACCESS EXCLUSIVE MODE;
DO $floor$ BEGIN
 IF EXISTS(SELECT 1 FROM public.business_assets)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_fuel)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_service)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_schedules)
 OR EXISTS(SELECT 1 FROM public.business_vehicle_renewals) THEN
  RAISE EXCEPTION '0082 down refused, nothing was dropped: asset or fleet records exist' USING ERRCODE='55000';
 END IF;
END $floor$;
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
  ELSE NULL END;
 IF resource_type IS NULL OR p_resource IS NULL THEN
  RAISE EXCEPTION 'Invalid business audit receipt' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,p_action,resource_type,p_resource::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_audit(uuid,text,text,uuid) TO desk_app;
DROP TABLE IF EXISTS public.business_vehicle_renewals;
DROP TABLE IF EXISTS public.business_vehicle_schedules;
DROP TABLE IF EXISTS public.business_vehicle_service;
DROP TABLE IF EXISTS public.business_vehicle_fuel;
DROP FUNCTION IF EXISTS public.require_business_vehicle_asset();
DROP TABLE IF EXISTS public.business_assets;
COMMIT;
