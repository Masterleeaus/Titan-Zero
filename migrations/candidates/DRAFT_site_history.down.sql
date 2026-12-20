-- Candidate rollback: preserve evidence; refuse destructive rollback when evidence exists.
BEGIN;
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM public.property_site_observations) OR EXISTS(SELECT 1 FROM public.property_issue_events) THEN RAISE EXCEPTION 'Site history evidence requires governed retention before rollback'; END IF;
END $guard$;
DROP FUNCTION IF EXISTS public.business_append_site_audit(uuid,text,text,uuid);
DROP TABLE IF EXISTS public.property_issue_events;
DROP TABLE IF EXISTS public.property_site_observations;
-- Do not remove shared RLS or grants: existing canonical tables may have other consumers.
DROP POLICY IF EXISTS site_history_scope ON public.property_issues;
DROP POLICY IF EXISTS site_history_scope ON public.visit_checklist_items;
-- Keep restrictive tenant fences on shared canonical records until schema owner reconciles privileges.
COMMIT;
