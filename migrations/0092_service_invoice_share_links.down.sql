-- Rollback for 0092. A link that has existed is evidence of what a customer was shown, so rollback
-- refuses while any link row exists and drops nothing.
BEGIN;
SET LOCAL row_security=off;
DO $floor$ BEGIN
 IF to_regclass('public.service_invoice_share_links') IS NOT NULL THEN
  LOCK TABLE public.service_invoice_share_links IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.service_invoice_share_links) THEN
   RAISE EXCEPTION '0092 down refused, nothing was dropped: invoice share links exist' USING ERRCODE='55000';
  END IF;
 END IF;
END $floor$;
-- Restore the 0082 audit allowlist.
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
DROP TABLE IF EXISTS public.service_invoice_share_links;
DROP FUNCTION IF EXISTS public.guard_service_invoice_share_link();
COMMIT;
