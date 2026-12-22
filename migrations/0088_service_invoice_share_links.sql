-- #1115 / #684: revocable customer view links for issued service invoices.
-- Only the SHA-256 of each link secret is stored. A link is read inside the company's own tenant
-- transaction (the link carries the company id), so row-level security bounds every public read and
-- no definer function is needed. One open link per invoice; making a new one revokes the old one.
-- Rows are never deleted: revocation is the only permitted change. Reapplying changes nothing.
-- Rollback: 0088_service_invoice_share_links.down.sql refuses while any link exists.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 OR to_regclass('public.service_invoices') IS NULL THEN
  RAISE EXCEPTION 'Invoice share links require the canonical restricted business boundary';
 END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.service_invoice_share_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 revoked_by text CHECK (revoked_by IS NULL OR length(revoked_by) BETWEEN 1 AND 255),
 FOREIGN KEY (company_id, invoice_id) REFERENCES public.service_invoices(company_id, id) ON DELETE RESTRICT,
 CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
 CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS service_invoice_share_links_one_open
 ON public.service_invoice_share_links (company_id, invoice_id) WHERE revoked_at IS NULL;

-- Revocation is the only change: set once, never cleared; no deletes or truncation.
CREATE OR REPLACE FUNCTION public.guard_service_invoice_share_link() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF TG_OP <> 'UPDATE' THEN
  RAISE EXCEPTION 'Invoice share links are append-only' USING ERRCODE='42501';
 END IF;
 IF (NEW.id,NEW.company_id,NEW.invoice_id,NEW.token_hash,NEW.created_by,NEW.created_at,NEW.expires_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.invoice_id,OLD.token_hash,OLD.created_by,OLD.created_at,OLD.expires_at)
  OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
  RAISE EXCEPTION 'Invoice share links can only be revoked once' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_service_invoice_share_link() FROM PUBLIC;
DROP TRIGGER IF EXISTS service_invoice_share_link_guard ON public.service_invoice_share_links;
CREATE TRIGGER service_invoice_share_link_guard BEFORE UPDATE OR DELETE ON public.service_invoice_share_links
 FOR EACH ROW EXECUTE FUNCTION public.guard_service_invoice_share_link();
DROP TRIGGER IF EXISTS service_invoice_share_link_no_truncate ON public.service_invoice_share_links;
CREATE TRIGGER service_invoice_share_link_no_truncate BEFORE TRUNCATE ON public.service_invoice_share_links
 FOR EACH STATEMENT EXECUTE FUNCTION public.guard_service_invoice_share_link();

ALTER TABLE public.service_invoice_share_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_invoice_share_links_tenant_boundary ON public.service_invoice_share_links;
CREATE POLICY service_invoice_share_links_tenant_boundary ON public.service_invoice_share_links FOR ALL TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.service_invoice_share_links FROM PUBLIC, desk_app;
GRANT SELECT, INSERT ON public.service_invoice_share_links TO desk_app;
GRANT UPDATE (revoked_at, revoked_by) ON public.service_invoice_share_links TO desk_app;

-- Allow the two link receipts in the business audit allowlist (0082 list plus share and share_revoke).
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
