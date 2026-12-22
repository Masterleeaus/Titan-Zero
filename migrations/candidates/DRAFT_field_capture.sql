-- #1162 candidate only. Internal manager text evidence; no binary media storage.
BEGIN;
DO $guard$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'Restricted desk_app required'; END IF; END $guard$;
CREATE UNIQUE INDEX IF NOT EXISTS visits_field_capture_parent_uidx ON public.visits(company_id,work_order_id,id);
CREATE TABLE IF NOT EXISTS public.field_capture_notes(
 id uuid PRIMARY KEY,company_id uuid NOT NULL,job_id uuid NOT NULL,visit_id uuid,
 actor_id text NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 255),
 source text NOT NULL CHECK(source IN ('manual_note','manual_transcript')),
 original_text text NOT NULL CHECK(length(btrim(original_text))>0 AND octet_length(original_text)<=24000),
 consent_confirmed boolean NOT NULL CHECK(consent_confirmed),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,job_id,id),
 FOREIGN KEY(company_id,job_id) REFERENCES public.work_orders(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,job_id,visit_id) REFERENCES public.visits(company_id,work_order_id,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS public.field_capture_reviews(
 id uuid PRIMARY KEY,company_id uuid NOT NULL,job_id uuid NOT NULL,capture_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),actor_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('snooze','dismiss','confirm','revise','resolve')),
 state text NOT NULL CHECK(state IN ('snoozed','dismissed','confirmed','resolved')),
 title text CHECK(title IS NULL OR length(title) BETWEEN 1 AND 500),
 due_at timestamptz,reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
 snoozed_until timestamptz,recorded_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,capture_id,version),
 FOREIGN KEY(company_id,job_id,capture_id) REFERENCES public.field_capture_notes(company_id,job_id,id) ON DELETE RESTRICT,
 CHECK((state IN ('confirmed','resolved') AND title IS NOT NULL AND snoozed_until IS NULL) OR
       (state='snoozed' AND title IS NULL AND due_at IS NULL AND snoozed_until IS NOT NULL) OR
       (state='dismissed' AND title IS NULL AND due_at IS NULL AND snoozed_until IS NULL))
);
CREATE INDEX IF NOT EXISTS field_capture_job_idx ON public.field_capture_notes(company_id,job_id,created_at,id);
CREATE INDEX IF NOT EXISTS field_capture_review_idx ON public.field_capture_reviews(company_id,capture_id,version DESC);
DO $scope$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['field_capture_notes','field_capture_reviews'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS capture_scope ON public.%I',t);
  EXECUTE format('CREATE POLICY capture_scope ON public.%I TO desk_app USING(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK(company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO desk_app',t);
 END LOOP;
END $scope$;
CREATE OR REPLACE FUNCTION public.business_append_field_capture_audit(p_company uuid,p_actor text,p_kind text,p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t text; present boolean;
BEGIN
 IF COALESCE(public.business_actor_role(p_company,p_actor),'') NOT IN ('owner','admin') THEN RAISE EXCEPTION 'Capture denied' USING ERRCODE='42501'; END IF;
 t:=CASE p_kind WHEN 'note' THEN 'field_capture_notes' WHEN 'review' THEN 'field_capture_reviews' ELSE NULL END;
 IF t IS NULL THEN RAISE EXCEPTION 'Invalid capture audit' USING ERRCODE='23514'; END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE company_id=$1 AND id=$2 AND actor_id=$3)',t) INTO present USING p_company,p_id,p_actor;
 IF NOT present THEN RAISE EXCEPTION 'Capture evidence missing' USING ERRCODE='42501'; END IF;
 INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity) VALUES(p_company,p_actor,'business.field_capture.'||p_kind,t,p_id::text,'{}'::jsonb,'info');
END $fn$;
REVOKE ALL ON FUNCTION public.business_append_field_capture_audit(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.business_append_field_capture_audit(uuid,text,text,uuid) TO desk_app;
COMMIT;
