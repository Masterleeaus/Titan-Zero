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
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
  EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
  IF pg_catalog.has_any_column_privilege('desk_app','public.'||t,'INSERT')
    OR pg_catalog.has_any_column_privilege('desk_app','public.'||t,'UPDATE')
    OR pg_catalog.has_table_privilege('desk_app','public.'||t,'DELETE') THEN
   RAISE EXCEPTION 'Procurement requires effective read-only privileges for desk_app';
  END IF;
 END LOOP;
END $scope$;
-- Immutable scoped receipt; adding one is part of the material create transaction.
CREATE TABLE IF NOT EXISTS public.job_material_create_receipts(
 material_id uuid PRIMARY KEY,
 company_id uuid NOT NULL,
 work_order_id uuid NOT NULL,
 intent jsonb NOT NULL CHECK(jsonb_typeof(intent)='object'),
 response jsonb NOT NULL CHECK(jsonb_typeof(response)='object'),
 FOREIGN KEY (company_id,material_id) REFERENCES public.job_material_lines(company_id,id) ON DELETE CASCADE,
 FOREIGN KEY (company_id,work_order_id) REFERENCES public.work_orders(company_id,id) ON DELETE CASCADE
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
DO $guard_receipt$
BEGIN
 IF pg_catalog.has_any_column_privilege('desk_app','public.job_material_create_receipts','INSERT')
  OR pg_catalog.has_any_column_privilege('desk_app','public.job_material_create_receipts','UPDATE')
  OR pg_catalog.has_table_privilege('desk_app','public.job_material_create_receipts','DELETE') THEN
  RAISE EXCEPTION 'Procurement requires effective read-only receipt privileges for desk_app';
 END IF;
END $guard_receipt$;
DROP TRIGGER IF EXISTS capture_job_material_create_receipt ON public.job_material_lines;
DROP FUNCTION IF EXISTS public.business_capture_job_material_receipt();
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
REVOKE ALL ON FUNCTION public.business_append_procurement_audit(uuid,text,text,uuid) FROM PUBLIC,desk_app;

-- Each app-callable mutation is a fixed, validated native command. The actor
-- is supplied by the trusted HTTP server; the DB verifies live membership
-- and the pinned transaction tenant but does not authenticate a browser user.
CREATE OR REPLACE FUNCTION public.business_procurement_require_actor(p_company uuid,p_actor text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin') THEN
  RAISE EXCEPTION 'Procurement action denied' USING ERRCODE='42501';
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION public.business_procurement_require_actor(uuid,text) FROM PUBLIC,desk_app;
CREATE OR REPLACE FUNCTION public.business_procurement_text(p_value text,p_max integer,p_optional boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT CASE WHEN p_value IS NULL THEN p_optional
   ELSE p_value=btrim(p_value) AND length(p_value) BETWEEN 1 AND p_max AND p_value !~ '[[:cntrl:]]' END
$fn$;
REVOKE ALL ON FUNCTION public.business_procurement_text(text,integer,boolean) FROM PUBLIC,desk_app;
CREATE OR REPLACE FUNCTION public.business_procurement_quantity(p_value numeric,p_min numeric)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT COALESCE(p_value BETWEEN p_min AND 999999999.999 AND p_value=trunc(p_value,3),false)
$fn$;
REVOKE ALL ON FUNCTION public.business_procurement_quantity(numeric,numeric) FROM PUBLIC,desk_app;
CREATE OR REPLACE FUNCTION public.procurement_create_inventory(p_company uuid,p_actor text,p_id uuid,p_name text,p_sku text,p_unit text,p_section text,p_qty numeric,p_reorder numeric)
RETURNS SETOF public.inventory_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result public.inventory_items;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_id IS NULL OR NOT public.business_procurement_text(p_name,200,false)
  OR NOT public.business_procurement_text(p_sku,100,true) OR NOT public.business_procurement_text(p_unit,50,false)
  OR NOT public.business_procurement_text(p_section,100,true) OR NOT public.business_procurement_quantity(p_qty,0)
  OR NOT public.business_procurement_quantity(p_reorder,0) THEN
  RAISE EXCEPTION 'Invalid inventory request' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.inventory_items(company_id,id,name,sku,unit_label,store_section,quantity,reorder_level)
 VALUES(p_company,p_id,p_name,p_sku,p_unit,p_section,p_qty,p_reorder) ON CONFLICT(id) DO NOTHING RETURNING * INTO result;
 IF FOUND THEN
  PERFORM public.business_append_procurement_audit(p_company,p_actor,'inventory.create',p_id);
 ELSE
  SELECT * INTO result FROM public.inventory_items WHERE company_id=p_company AND id=p_id;
  IF NOT FOUND OR (result.name,result.sku,result.unit_label,result.store_section,result.quantity,result.reorder_level)
   IS DISTINCT FROM (p_name,p_sku,p_unit,p_section,p_qty,p_reorder) THEN
   RAISE EXCEPTION 'Inventory request conflicts' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEXT result;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_record_stock_count(p_company uuid,p_actor text,p_id uuid,p_qty numeric,p_revision timestamptz)
RETURNS SETOF public.inventory_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result public.inventory_items;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_id IS NULL OR p_revision IS NULL OR NOT isfinite(p_revision) OR NOT public.business_procurement_quantity(p_qty,0) THEN
  RAISE EXCEPTION 'Invalid stock count' USING ERRCODE='23514';
 END IF;
 UPDATE public.inventory_items SET quantity=p_qty,updated_at=clock_timestamp()
 WHERE company_id=p_company AND id=p_id AND updated_at=p_revision RETURNING * INTO result;
 IF NOT FOUND THEN RAISE EXCEPTION 'Stock revision conflicts' USING ERRCODE='23514'; END IF;
 PERFORM public.business_append_procurement_audit(p_company,p_actor,'inventory.count',p_id);
 RETURN NEXT result;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_add_material(p_company uuid,p_actor text,p_job uuid,p_id uuid,p_name text,p_qty numeric,p_unit text,p_section text,p_sku text)
RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE parent_status text; accepted jsonb; saved public.job_material_create_receipts; material public.job_material_lines; response jsonb;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_job IS NULL OR p_id IS NULL OR NOT public.business_procurement_text(p_name,200,false)
  OR NOT public.business_procurement_text(p_unit,50,false) OR NOT public.business_procurement_text(p_section,100,true)
  OR NOT public.business_procurement_text(p_sku,100,true) OR NOT public.business_procurement_quantity(p_qty,0.001) THEN
  RAISE EXCEPTION 'Invalid material request' USING ERRCODE='23514';
 END IF;
 SELECT status INTO parent_status FROM public.work_orders WHERE company_id=p_company AND id=p_job FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 accepted:=jsonb_build_object('jobId',p_job,'name',p_name,'quantity',p_qty::numeric(12,3)::text,
  'unitLabel',p_unit,'storeSection',p_section,'sku',p_sku);
 SELECT * INTO saved FROM public.job_material_create_receipts WHERE company_id=p_company AND work_order_id=p_job AND material_id=p_id;
 IF FOUND THEN
  IF saved.intent IS DISTINCT FROM accepted THEN RAISE EXCEPTION 'Material request conflicts' USING ERRCODE='23514'; END IF;
  RETURN NEXT saved.response;
  RETURN;
 END IF;
 IF parent_status IN ('completed','cancelled') THEN RAISE EXCEPTION 'Job closed' USING ERRCODE='23514'; END IF;
 INSERT INTO public.job_material_lines(company_id,work_order_id,id,name,quantity,unit_label,store_section,sku,status,source)
 VALUES(p_company,p_job,p_id,p_name,p_qty,p_unit,p_section,p_sku,'needed','manual') ON CONFLICT(id) DO NOTHING RETURNING * INTO material;
 IF NOT FOUND THEN RAISE EXCEPTION 'Material request conflicts' USING ERRCODE='23514'; END IF;
 response:=accepted||jsonb_build_object('id',material.id,'companyId',material.company_id,'status',material.status,
  'source',material.source,'sortOrder',material.sort_order,'revision',material.updated_at::text);
 INSERT INTO public.job_material_create_receipts(material_id,company_id,work_order_id,intent,response)
 VALUES(p_id,p_company,p_job,accepted,response);
 PERFORM public.business_append_procurement_audit(p_company,p_actor,'job_material.create',p_id);
 RETURN NEXT response;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_record_material_status(p_company uuid,p_actor text,p_job uuid,p_id uuid,p_status text,p_revision timestamptz)
RETURNS SETOF public.job_material_lines LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE parent_status text; result public.job_material_lines;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_job IS NULL OR p_id IS NULL OR p_status IS NULL OR p_status NOT IN ('needed','purchased','on_truck','not_needed')
  OR p_revision IS NULL OR NOT isfinite(p_revision) THEN
  RAISE EXCEPTION 'Invalid material status' USING ERRCODE='23514';
 END IF;
 SELECT status INTO parent_status FROM public.work_orders WHERE company_id=p_company AND id=p_job FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 IF parent_status IN ('completed','cancelled') THEN RAISE EXCEPTION 'Job closed' USING ERRCODE='23514'; END IF;
 UPDATE public.job_material_lines SET status=p_status,updated_at=clock_timestamp()
 WHERE company_id=p_company AND work_order_id=p_job AND id=p_id AND updated_at=p_revision RETURNING * INTO result;
 IF NOT FOUND THEN RAISE EXCEPTION 'Material revision conflicts' USING ERRCODE='23514'; END IF;
 PERFORM public.business_append_procurement_audit(p_company,p_actor,'job_material.status',p_id);
 RETURN NEXT result;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_create_purchase_draft(p_company uuid,p_actor text,p_id uuid,p_supplier text,p_notes text)
RETURNS SETOF public.purchase_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result public.purchase_orders;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_id IS NULL OR NOT public.business_procurement_text(p_supplier,200,false)
  OR NOT public.business_procurement_text(p_notes,1000,true) THEN
  RAISE EXCEPTION 'Invalid purchase draft' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.purchase_orders(company_id,id,supplier_name,notes,status,total_cents)
 VALUES(p_company,p_id,p_supplier,p_notes,'draft',0) ON CONFLICT(id) DO NOTHING RETURNING * INTO result;
 IF FOUND THEN
  PERFORM public.business_append_procurement_audit(p_company,p_actor,'purchase_order.draft',p_id);
 ELSE
  SELECT * INTO result FROM public.purchase_orders WHERE company_id=p_company AND id=p_id;
  IF NOT FOUND OR (result.supplier_name,result.notes,result.status,result.total_cents)
   IS DISTINCT FROM (p_supplier,p_notes,'draft'::text,0) THEN
   RAISE EXCEPTION 'Purchase draft conflicts' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEXT result;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_cancel_purchase_draft(p_company uuid,p_actor text,p_id uuid,p_revision timestamptz)
RETURNS SETOF public.purchase_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result public.purchase_orders;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_id IS NULL OR p_revision IS NULL OR NOT isfinite(p_revision) THEN
  RAISE EXCEPTION 'Invalid purchase revision' USING ERRCODE='23514';
 END IF;
 UPDATE public.purchase_orders SET status='cancelled',updated_at=clock_timestamp()
 WHERE company_id=p_company AND id=p_id AND status='draft' AND updated_at=p_revision RETURNING * INTO result;
 IF NOT FOUND THEN RAISE EXCEPTION 'Purchase revision conflicts' USING ERRCODE='23514'; END IF;
 PERFORM public.business_append_procurement_audit(p_company,p_actor,'purchase_order.cancel_draft',p_id);
 RETURN NEXT result;
END $fn$;
CREATE OR REPLACE FUNCTION public.procurement_record_supplier_bill(p_company uuid,p_actor text,p_id uuid,p_order uuid,p_supplier text,p_number text,p_amount integer,p_due date)
RETURNS SETOF public.supplier_bills LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result public.supplier_bills; linked public.purchase_orders; duplicate_count bigint;
BEGIN
 PERFORM public.business_procurement_require_actor(p_company,p_actor);
 IF p_id IS NULL OR NOT public.business_procurement_text(p_supplier,200,false)
  OR NOT public.business_procurement_text(p_number,100,false) OR p_amount IS NULL OR p_amount<0
  OR (p_due IS NOT NULL AND NOT isfinite(p_due)) THEN
  RAISE EXCEPTION 'Invalid supplier bill reference' USING ERRCODE='23514';
 END IF;
 IF p_order IS NOT NULL THEN
  SELECT * INTO linked FROM public.purchase_orders WHERE company_id=p_company AND id=p_order FOR SHARE;
  IF NOT FOUND OR lower(btrim(linked.supplier_name))<>lower(p_supplier) OR linked.status='cancelled' THEN
   RAISE EXCEPTION 'Supplier bill order conflicts' USING ERRCODE='23514';
  END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_company,'supplier_bill',lower(p_supplier),lower(p_number))::text,0));
 SELECT count(*) INTO duplicate_count FROM (SELECT 1 FROM public.supplier_bills
  WHERE company_id=p_company AND lower(btrim(supplier_name))=lower(p_supplier)
   AND lower(btrim(bill_number))=lower(p_number) LIMIT 2) AS refs;
 IF duplicate_count>0 THEN
  SELECT * INTO result FROM public.supplier_bills WHERE company_id=p_company AND id=p_id;
  IF duplicate_count<>1 OR NOT FOUND OR (result.purchase_order_id,result.supplier_name,result.bill_number,result.amount_cents,result.due_date,result.status)
   IS DISTINCT FROM (p_order,p_supplier,p_number,p_amount,p_due,'received'::text) THEN
   RAISE EXCEPTION 'Supplier bill reference conflicts' USING ERRCODE='23514';
  END IF;
 ELSE
  INSERT INTO public.supplier_bills(company_id,id,purchase_order_id,supplier_name,bill_number,amount_cents,due_date,status)
  VALUES(p_company,p_id,p_order,p_supplier,p_number,p_amount,p_due,'received') ON CONFLICT(id) DO NOTHING RETURNING * INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier bill reference conflicts' USING ERRCODE='23514'; END IF;
  PERFORM public.business_append_procurement_audit(p_company,p_actor,'supplier_bill.record',p_id);
 END IF;
 RETURN NEXT result;
END $fn$;
DO $permissions$
DECLARE routine regprocedure;
BEGIN
 FOREACH routine IN ARRAY ARRAY[
  'public.procurement_create_inventory(uuid,text,uuid,text,text,text,text,numeric,numeric)'::regprocedure,
  'public.procurement_record_stock_count(uuid,text,uuid,numeric,timestamptz)'::regprocedure,
  'public.procurement_add_material(uuid,text,uuid,uuid,text,numeric,text,text,text)'::regprocedure,
  'public.procurement_record_material_status(uuid,text,uuid,uuid,text,timestamptz)'::regprocedure,
  'public.procurement_create_purchase_draft(uuid,text,uuid,text,text)'::regprocedure,
  'public.procurement_cancel_purchase_draft(uuid,text,uuid,timestamptz)'::regprocedure,
  'public.procurement_record_supplier_bill(uuid,text,uuid,uuid,text,text,integer,date)'::regprocedure
 ] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,desk_app',routine);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO desk_app',routine);
 END LOOP;
END $permissions$;
COMMIT;
