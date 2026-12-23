-- #477: explicit native booking permission separate from paid AI grants.
-- No existing environment allowlist or legacy pairing is promoted to a grant.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 OR to_regprocedure('public.business_actor_role(uuid,text)') IS NULL
 OR to_regclass('public.audit_logs') IS NULL
 THEN RAISE EXCEPTION 'Booking grant requires restricted native authority and audit'; END IF;
END $guard$;
ALTER TABLE public.tzfd_site_connections
 ADD COLUMN IF NOT EXISTS booking_allowed boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS booking_grant_paired_at timestamptz,
 ADD COLUMN IF NOT EXISTS booking_grant_updated_at timestamptz,
 ADD COLUMN IF NOT EXISTS booking_grant_revision_at timestamptz,
 ADD COLUMN IF NOT EXISTS booking_grant_updated_by varchar(255);

-- The existing site management and paid grant commands keep only the columns they actually need.
-- desk_app cannot directly forge booking permission, paired_at or a paired site's identity.
REVOKE INSERT, UPDATE ON public.tzfd_site_connections FROM desk_app;
REVOKE INSERT (booking_allowed, booking_grant_paired_at, booking_grant_updated_at, booking_grant_revision_at, booking_grant_updated_by, paired_at, site_id)
 ON public.tzfd_site_connections FROM desk_app;
REVOKE UPDATE (booking_allowed, booking_grant_paired_at, booking_grant_updated_at, booking_grant_revision_at, booking_grant_updated_by, paired_at, site_id)
 ON public.tzfd_site_connections FROM desk_app;
GRANT INSERT (id,company_id,label,secret_ciphertext,status,pairing_code_hash,pairing_expires_at,created_by)
 ON public.tzfd_site_connections TO desk_app;
GRANT UPDATE (pairing_code_hash,pairing_expires_at,status,revoked_at,paid_assistant_allowed,paid_team_allowed,
 paid_grant_paired_at,paid_grant_updated_at,paid_grant_updated_by)
 ON public.tzfd_site_connections TO desk_app;


-- A revoked or replaced physical pairing must never regain an old booking grant.
CREATE OR REPLACE FUNCTION public.invalidate_tzfd_booking_site_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF NEW.status IS DISTINCT FROM 'active' OR NEW.paired_at IS DISTINCT FROM OLD.paired_at
 OR NEW.site_id IS DISTINCT FROM OLD.site_id THEN
  NEW.booking_allowed:=false;
  NEW.booking_grant_paired_at:=NULL;
  -- Invalidate any preview from the former active pairing, even if no permission had been granted.
  -- Keep explicit change/audit history separate from this concurrency token.
  IF OLD.status='active' THEN
   NEW.booking_grant_revision_at:=GREATEST(clock_timestamp(), OLD.booking_grant_revision_at+interval '1 microsecond');
  END IF;
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS invalidate_tzfd_booking_site_grant ON public.tzfd_site_connections;
CREATE TRIGGER invalidate_tzfd_booking_site_grant BEFORE UPDATE OF status,paired_at,site_id
 ON public.tzfd_site_connections FOR EACH ROW EXECUTE FUNCTION public.invalidate_tzfd_booking_site_grant();

-- The same connection row lock used by signed booking/revocation serializes a current owner/admin's grant.
CREATE OR REPLACE FUNCTION public.set_tzfd_booking_site_grant(p_company uuid,p_connection uuid,p_actor text,p_allowed boolean,p_revision text)
RETURNS TABLE(allowed boolean,revision text,paired_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE current_row public.tzfd_site_connections%ROWTYPE; before_allowed boolean; before_revision text; actor_role text;
BEGIN
 IF p_company IS NULL OR p_company IS DISTINCT FROM nullif(current_setting('app.company_id',true),'')::uuid
 OR current_setting('transaction_isolation') <> 'read committed'
 OR p_connection IS NULL OR p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 255
 OR p_allowed IS NULL OR p_revision IS NULL OR length(p_revision)>80
 THEN RAISE EXCEPTION 'Booking grant scope denied' USING ERRCODE='42501'; END IF;
 actor_role:=public.business_actor_role(p_company,p_actor);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin')
 THEN RAISE EXCEPTION 'Booking grant owner or admin required' USING ERRCODE='42501'; END IF;
 SELECT c.* INTO current_row FROM public.tzfd_site_connections c
 WHERE c.company_id=p_company AND c.id=p_connection AND c.status='active' AND c.paired_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Booking grant changed' USING ERRCODE='40001'; END IF;
 before_revision:=extract(epoch FROM current_row.paired_at)::text || ':' || COALESCE(extract(epoch FROM current_row.booking_grant_revision_at)::text,'none');
 IF before_revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Booking grant changed' USING ERRCODE='40001'; END IF;
 before_allowed:=COALESCE(current_row.booking_allowed AND current_row.booking_grant_paired_at=current_row.paired_at,false);
 IF before_allowed IS DISTINCT FROM p_allowed THEN
  UPDATE public.tzfd_site_connections c SET
    booking_allowed=p_allowed,
    booking_grant_paired_at=c.paired_at,
    booking_grant_updated_at=GREATEST(clock_timestamp(),c.booking_grant_updated_at+interval '1 microsecond'),
    booking_grant_revision_at=GREATEST(clock_timestamp(),c.booking_grant_revision_at+interval '1 microsecond'),
    booking_grant_updated_by=p_actor
  WHERE c.company_id=p_company AND c.id=p_connection RETURNING c.* INTO current_row;
  INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
  VALUES(p_company,p_actor,'front_desk.booking_grant.set','front_desk_connection',p_connection::text,
  jsonb_build_object('fromAllowed',before_allowed,'toAllowed',p_allowed,'pairedAt',current_row.paired_at),'info');
 END IF;
 RETURN QUERY SELECT COALESCE(current_row.booking_allowed AND current_row.booking_grant_paired_at=current_row.paired_at,false),
 extract(epoch FROM current_row.paired_at)::text || ':' || COALESCE(extract(epoch FROM current_row.booking_grant_revision_at)::text,'none'),
 current_row.paired_at;
END $fn$;
REVOKE ALL ON FUNCTION public.set_tzfd_booking_site_grant(uuid,uuid,text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_tzfd_booking_site_grant(uuid,uuid,text,boolean,text) TO desk_app;
COMMIT;
