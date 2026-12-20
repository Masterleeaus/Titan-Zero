-- #1163: property site history, condition notes and issue events (promoted from candidates on owner request, 20 Dec 2026).
-- Routes stay off until SITE_HISTORY_ENABLED=true (server) and VITE_SITE_HISTORY_ENABLED=true (client build).
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'Site history requires restricted desk_app'; END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.property_site_observations(
 id uuid PRIMARY KEY, company_id uuid NOT NULL, property_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('note','condition')),
 area text, condition text CHECK(condition IN ('good','fair','poor','critical','not_assessed')),
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 pinned boolean NOT NULL DEFAULT false, visit_id uuid,
 actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),
 FOREIGN KEY(company_id,property_id) REFERENCES public.properties(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,visit_id) REFERENCES public.visits(company_id,id) ON DELETE RESTRICT,
 CHECK((kind='note' AND area IS NULL AND condition IS NULL) OR (kind='condition' AND area IS NOT NULL AND length(area) BETWEEN 1 AND 200 AND condition IS NOT NULL AND NOT pinned))
);
CREATE INDEX IF NOT EXISTS property_site_observations_scope_idx ON public.property_site_observations(company_id,property_id,created_at DESC,id);
CREATE UNIQUE INDEX IF NOT EXISTS property_issues_site_event_parent_uidx ON public.property_issues(company_id,property_id,id);
CREATE TABLE IF NOT EXISTS public.property_issue_events(
 id uuid PRIMARY KEY, company_id uuid NOT NULL, property_id uuid NOT NULL, issue_id uuid NOT NULL,
 actor_id text NOT NULL, action text NOT NULL CHECK(action IN ('created','reviewed')),
 previous_status text CHECK(previous_status IN ('open','monitoring','resolved','referred')),
 status text NOT NULL CHECK(status IN ('open','monitoring','resolved','referred')),
 severity text NOT NULL CHECK(severity IN ('minor','moderate','major','critical')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),
 FOREIGN KEY(company_id,property_id) REFERENCES public.properties(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,property_id,issue_id) REFERENCES public.property_issues(company_id,property_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS property_issue_events_scope_idx ON public.property_issue_events(company_id,property_id,created_at DESC,id);
DO $scope$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['property_issues','property_site_observations','property_issue_events','visit_checklist_items'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS site_history_scope ON public.%I',t);
  EXECUTE format('DROP POLICY IF EXISTS site_history_fence ON public.%I',t);
  EXECUTE format('CREATE POLICY site_history_scope ON public.%I TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('CREATE POLICY site_history_fence ON public.%I AS RESTRICTIVE TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
 END LOOP;
END $scope$;
REVOKE ALL ON public.property_site_observations,public.property_issue_events FROM PUBLIC,desk_app;
GRANT SELECT,INSERT ON public.property_site_observations,public.property_issue_events TO desk_app;
GRANT SELECT,INSERT,UPDATE ON public.property_issues TO desk_app;
GRANT SELECT ON public.visit_checklist_items TO desk_app;
CREATE OR REPLACE FUNCTION public.business_append_site_audit(p_company uuid,p_actor text,p_action text,p_resource uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t text; present boolean;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin') THEN RAISE EXCEPTION 'Site history denied' USING ERRCODE='42501'; END IF;
 t:=CASE WHEN p_action='site.observation.record' THEN 'property_site_observations' WHEN p_action='site.issue.event' THEN 'property_issue_events' ELSE NULL END;
 IF t IS NULL OR p_resource IS NULL THEN RAISE EXCEPTION 'Invalid site audit' USING ERRCODE='23514'; END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE company_id=$1 AND id=$2 AND actor_id=$3)',t) INTO present USING p_company,p_resource,p_actor;
 IF NOT present THEN RAISE EXCEPTION 'Site evidence unavailable' USING ERRCODE='42501'; END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
 VALUES(p_company,p_actor,'business.'||p_action,t,p_resource::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_site_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_site_audit(uuid,text,text,uuid) TO desk_app;
COMMIT;
