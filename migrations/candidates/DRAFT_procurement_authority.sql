-- #1156 candidate only. Reconcile migration ownership, privileges and registration before activation.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Procurement requires restricted desk_app';
 END IF;
END $guard$;
DO $scope$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_items','job_material_lines','purchase_orders','supplier_bills'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS procurement_scope ON public.%I',t);
  EXECUTE format('DROP POLICY IF EXISTS procurement_fence ON public.%I',t);
  EXECUTE format('CREATE POLICY procurement_scope ON public.%I TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('CREATE POLICY procurement_fence ON public.%I AS RESTRICTIVE TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON public.%I TO desk_app',t);
 END LOOP;
END $scope$;
-- Immutable scoped receipt; adding one is part of the material create transaction.
CREATE TABLE IF NOT EXISTS public.job_material_create_receipts(
 material_id uuid PRIMARY KEY REFERENCES public.job_material_lines(id) ON DELETE CASCADE,
 company_id uuid NOT NULL,
 work_order_id uuid NOT NULL,
 intent jsonb NOT NULL CHECK(jsonb_typeof(intent)='object'),
 response jsonb NOT NULL CHECK(jsonb_typeof(response)='object')
);
ALTER TABLE public.job_material_create_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS procurement_receipt_scope ON public.job_material_create_receipts;
DROP POLICY IF EXISTS procurement_receipt_fence ON public.job_material_create_receipts;
CREATE POLICY procurement_receipt_scope ON public.job_material_create_receipts FOR SELECT TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
CREATE POLICY procurement_receipt_fence ON public.job_material_create_receipts AS RESTRICTIVE FOR SELECT TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.job_material_create_receipts FROM PUBLIC,desk_app;
GRANT SELECT ON public.job_material_create_receipts TO desk_app;
CREATE OR REPLACE FUNCTION public.business_capture_job_material_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $receipt$
DECLARE original_intent jsonb;
BEGIN
 IF NEW.source='manual' AND NEW.status='needed' THEN
  original_intent:=jsonb_build_object('jobId',NEW.work_order_id,'name',NEW.name,
   'quantity',NEW.quantity::text,'unitLabel',NEW.unit_label,'storeSection',NEW.store_section,'sku',NEW.sku);
  INSERT INTO public.job_material_create_receipts(material_id,company_id,work_order_id,intent,response)
  VALUES(NEW.id,NEW.company_id,NEW.work_order_id,original_intent,
   original_intent||jsonb_build_object('id',NEW.id,'companyId',NEW.company_id,'status',NEW.status,
    'source',NEW.source,'sortOrder',NEW.sort_order,'revision',NEW.updated_at::text));
 END IF;
 RETURN NEW;
END $receipt$;
REVOKE ALL ON FUNCTION public.business_capture_job_material_receipt() FROM PUBLIC,desk_app;
DROP TRIGGER IF EXISTS capture_job_material_create_receipt ON public.job_material_lines;
CREATE TRIGGER capture_job_material_create_receipt AFTER INSERT ON public.job_material_lines
 FOR EACH ROW EXECUTE FUNCTION public.business_capture_job_material_receipt();
CREATE OR REPLACE FUNCTION public.business_append_procurement_audit(p_company uuid,p_actor text,p_action text,p_resource uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE resource_type text; found_record boolean;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin') THEN
  RAISE EXCEPTION 'Procurement action denied' USING ERRCODE='42501';
 END IF;
 resource_type:=CASE
  WHEN p_action IN ('inventory.create','inventory.count') THEN 'inventory_items'
  WHEN p_action IN ('job_material.create','job_material.status') THEN 'job_material_lines'
  WHEN p_action IN ('purchase_order.draft','purchase_order.cancel_draft') THEN 'purchase_orders'
  WHEN p_action='supplier_bill.record' THEN 'supplier_bills' ELSE NULL END;
 IF resource_type IS NULL OR p_resource IS NULL THEN RAISE EXCEPTION 'Invalid procurement audit' USING ERRCODE='23514'; END IF;
 EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id=$1 AND id=$2)',resource_type) INTO found_record USING p_company,p_resource;
 IF NOT found_record THEN RAISE EXCEPTION 'Procurement resource not found' USING ERRCODE='42501'; END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,'business.'||p_action,resource_type,p_resource::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_procurement_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_procurement_audit(uuid,text,text,uuid) TO desk_app;
COMMIT;
