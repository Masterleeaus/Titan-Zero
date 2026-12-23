-- Provisional 0090: explicit owner opt-in and durable one-attempt local-day slot.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Team brief requires restricted desk_app';
 END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.workforce_team_morning_brief_settings (
 company_id uuid PRIMARY KEY REFERENCES public.companies(id),
 enabled boolean NOT NULL DEFAULT false,
 timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
 revision integer NOT NULL CHECK (revision>0),
 actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 255),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.workforce_team_morning_brief_slots (
 company_id uuid NOT NULL REFERENCES public.companies(id),
 local_day date NOT NULL,
 revision integer NOT NULL CHECK (revision>0),
 state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed','completed','failed')),
 run_id text,
 claimed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (company_id,local_day)
);
DO $policies$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['workforce_team_morning_brief_settings','workforce_team_morning_brief_slots'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS team_morning_brief_tenant ON public.%I',t);
  EXECUTE format('CREATE POLICY team_morning_brief_tenant ON public.%I FOR ALL TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, desk_app',t);
  EXECUTE format('GRANT SELECT ON public.%I TO desk_app',t);
 END LOOP;
END $policies$;
GRANT INSERT (company_id,enabled,timezone,revision,actor_id), UPDATE (enabled,timezone,revision,actor_id,updated_at) ON public.workforce_team_morning_brief_settings TO desk_app;
GRANT INSERT (company_id,local_day,revision), UPDATE (state,run_id) ON public.workforce_team_morning_brief_slots TO desk_app;
COMMIT;
