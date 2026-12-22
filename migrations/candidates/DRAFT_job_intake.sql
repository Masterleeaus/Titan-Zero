-- #1165 candidate; do not register until independent schema/retention review.
BEGIN;
DO $guard$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'Restricted desk_app required'; END IF; END $guard$;
CREATE TABLE IF NOT EXISTS public.job_intake_template_revisions(
 id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
 template_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),actor_id text NOT NULL,
 config jsonb NOT NULL CHECK(jsonb_typeof(config)='object' AND octet_length(config::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),UNIQUE(company_id,template_id,version)
);
CREATE TABLE IF NOT EXISTS public.job_intake_assessments(
 id uuid PRIMARY KEY,company_id uuid NOT NULL,job_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),
 template_revision_id uuid NOT NULL,actor_id text NOT NULL,
 answers jsonb NOT NULL CHECK(jsonb_typeof(answers)='object' AND octet_length(answers::text)<=65536),
 decision text NOT NULL CHECK(decision IN ('pending','approved','declined','site_review')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),UNIQUE(company_id,job_id,version),
 FOREIGN KEY(company_id,job_id) REFERENCES public.work_orders(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,template_revision_id) REFERENCES public.job_intake_template_revisions(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS job_intake_latest_idx ON public.job_intake_assessments(company_id,job_id,version DESC);
DO $scope$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['job_intake_template_revisions','job_intake_assessments'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS intake_scope ON public.%I',t);
  EXECUTE format('CREATE POLICY intake_scope ON public.%I TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO desk_app',t);
 END LOOP;
END $scope$;
CREATE OR REPLACE FUNCTION public.business_append_job_intake_audit(p_company uuid,p_actor text,p_kind text,p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t text; r text; present boolean;
BEGIN
 r:=public.business_actor_role(p_company,p_actor);
 IF p_kind='template' AND r='owner' THEN t:='job_intake_template_revisions';
 ELSIF p_kind='assessment' AND r IN ('owner','admin') THEN t:='job_intake_assessments';
 ELSE RAISE EXCEPTION 'Intake audit denied' USING ERRCODE='42501'; END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE company_id=$1 AND id=$2 AND actor_id=$3)',t) INTO present USING p_company,p_id,p_actor;
 IF NOT present THEN RAISE EXCEPTION 'Intake evidence missing' USING ERRCODE='42501'; END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity) VALUES(p_company,p_actor,'business.job_intake.'||p_kind,t,p_id::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_job_intake_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_job_intake_audit(uuid,text,text,uuid) TO desk_app;
COMMIT;
