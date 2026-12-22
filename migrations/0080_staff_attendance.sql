-- #1164: staff time clock and attendance evidence (promoted from candidates on owner request, 20 Dec 2026).
-- Routes stay off until STAFF_ATTENDANCE_ENABLED=true (server) and VITE_STAFF_ATTENDANCE_ENABLED=true (client build).
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) OR to_regclass('public.companies') IS NULL THEN
  RAISE EXCEPTION 'Restricted attendance boundary required';
 END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.staff_attendance_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
 staff_id text NOT NULL CHECK(length(staff_id) BETWEEN 1 AND 255),
 clock_in_at timestamptz NOT NULL,
 clock_out_at timestamptz,
 voided_at timestamptz,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 UNIQUE(company_id,id),
 UNIQUE(company_id,staff_id,id),
 CHECK(clock_out_at IS NULL OR clock_out_at>clock_in_at),
 CHECK(voided_at IS NULL OR voided_at>=clock_in_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_attendance_one_open ON public.staff_attendance_sessions(company_id,staff_id) WHERE clock_out_at IS NULL AND voided_at IS NULL;
CREATE INDEX IF NOT EXISTS staff_attendance_history ON public.staff_attendance_sessions(company_id,staff_id,clock_in_at);
CREATE TABLE IF NOT EXISTS public.staff_attendance_events (
 company_id uuid NOT NULL,
 actor_id text NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 255),
 staff_id text NOT NULL CHECK(length(staff_id) BETWEEN 1 AND 255),
 session_id uuid NOT NULL,
 command_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('clock_in','clock_out','correct','void')),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 reason text CHECK(length(reason) BETWEEN 1 AND 1000),
 before_state jsonb,
 after_state jsonb NOT NULL CHECK(jsonb_typeof(after_state)='object'),
 recorded_at timestamptz NOT NULL,
 PRIMARY KEY(company_id,actor_id,command_id),
 FOREIGN KEY(company_id,staff_id,session_id) REFERENCES public.staff_attendance_sessions(company_id,staff_id,id) ON DELETE RESTRICT,
 CHECK((action IN ('correct','void') AND reason IS NOT NULL) OR (action IN ('clock_in','clock_out') AND reason IS NULL)),
 CHECK((after_state->>'companyId') IS NOT DISTINCT FROM company_id::text AND (after_state->>'staffId') IS NOT DISTINCT FROM staff_id AND (after_state->>'id') IS NOT DISTINCT FROM session_id::text),
 CHECK((action='clock_in' AND before_state IS NULL) OR (action<>'clock_in' AND before_state IS NOT NULL AND jsonb_typeof(before_state)='object'))
);
CREATE OR REPLACE FUNCTION public.guard_staff_attendance_overlap() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF NEW.clock_in_at>clock_timestamp() OR NEW.clock_out_at>clock_timestamp() OR NEW.voided_at>clock_timestamp() THEN
  RAISE EXCEPTION 'Future attendance evidence' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' AND NEW.version<>1 THEN RAISE EXCEPTION 'Invalid initial attendance revision' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (OLD.voided_at IS NOT NULL OR (NEW.id,NEW.company_id,NEW.staff_id,NEW.version) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.staff_id,OLD.version+1)) THEN
  RAISE EXCEPTION 'Attendance revision or identity changed' USING ERRCODE='23514';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.company_id::text||':attendance:staff:'||NEW.staff_id,0));
 IF NEW.voided_at IS NULL AND EXISTS(SELECT 1 FROM public.staff_attendance_sessions s WHERE s.company_id=NEW.company_id AND s.staff_id=NEW.staff_id AND s.id<>NEW.id AND s.voided_at IS NULL AND s.clock_in_at<coalesce(NEW.clock_out_at,'infinity'::timestamptz) AND coalesce(s.clock_out_at,'infinity'::timestamptz)>NEW.clock_in_at) THEN
  RAISE EXCEPTION 'Attendance sessions overlap' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS staff_attendance_overlap ON public.staff_attendance_sessions;
CREATE TRIGGER staff_attendance_overlap BEFORE INSERT OR UPDATE ON public.staff_attendance_sessions FOR EACH ROW EXECUTE FUNCTION public.guard_staff_attendance_overlap();
CREATE INDEX IF NOT EXISTS staff_attendance_event_history ON public.staff_attendance_events(company_id,staff_id,session_id,recorded_at);
CREATE UNIQUE INDEX IF NOT EXISTS staff_attendance_event_revision ON public.staff_attendance_events(company_id,staff_id,session_id,((after_state->>'version')::integer));
-- Each session revision must have an event matching its persisted facts in the same transaction.
-- Deferral allows the native writer to create the session before its receipt.
CREATE OR REPLACE FUNCTION public.require_staff_attendance_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.staff_attendance_events e WHERE e.company_id=NEW.company_id AND e.staff_id=NEW.staff_id AND e.session_id=NEW.id
 AND (e.after_state->>'version')::integer=NEW.version
 AND (e.after_state->>'clockInAt')::timestamptz=date_trunc('milliseconds',NEW.clock_in_at)
 AND (e.after_state->>'clockOutAt')::timestamptz IS NOT DISTINCT FROM date_trunc('milliseconds',NEW.clock_out_at)
 AND (e.after_state->>'voidedAt')::timestamptz IS NOT DISTINCT FROM date_trunc('milliseconds',NEW.voided_at))
 THEN RAISE EXCEPTION 'Attendance revision requires matching evidence receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
DROP TRIGGER IF EXISTS staff_attendance_requires_event ON public.staff_attendance_sessions;
CREATE CONSTRAINT TRIGGER staff_attendance_requires_event AFTER INSERT OR UPDATE ON public.staff_attendance_sessions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.require_staff_attendance_event();
-- Only the current persisted revision may receive an event, and the actor/target must be current scoped members.
CREATE OR REPLACE FUNCTION public.guard_staff_attendance_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE s public.staff_attendance_sessions%ROWTYPE; actor_role text;
BEGIN
 actor_role:=public.business_actor_role(NEW.company_id,NEW.actor_id);
 IF coalesce(actor_role,'') NOT IN ('owner','admin','member') OR
  (NEW.action IN ('correct','void') AND actor_role NOT IN ('owner','admin')) OR
  (NEW.action IN ('clock_in','clock_out') AND NEW.actor_id<>NEW.staff_id) OR
  coalesce(public.business_actor_role(NEW.company_id,NEW.staff_id),'') NOT IN ('owner','admin','member')
 THEN RAISE EXCEPTION 'Attendance event actor denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public.staff_attendance_sessions WHERE company_id=NEW.company_id AND staff_id=NEW.staff_id AND id=NEW.session_id;
 IF NOT FOUND OR (NEW.after_state->>'version')::integer IS DISTINCT FROM s.version OR
 (NEW.after_state->>'clockInAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds',s.clock_in_at) OR
 (NEW.after_state->>'clockOutAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds',s.clock_out_at) OR
 (NEW.after_state->>'voidedAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds',s.voided_at)
 THEN RAISE EXCEPTION 'Attendance receipt does not match persisted revision' USING ERRCODE='23514'; END IF;
 IF (NEW.action='clock_in' AND (s.version<>1 OR s.clock_out_at IS NOT NULL OR s.voided_at IS NOT NULL)) OR
 (NEW.action<>'clock_in' AND NOT EXISTS(SELECT 1 FROM public.staff_attendance_events e WHERE e.company_id=NEW.company_id AND e.staff_id=NEW.staff_id AND e.session_id=NEW.session_id AND (e.after_state->>'version')::integer=s.version-1 AND e.after_state=NEW.before_state)) OR
 (NEW.action='clock_out' AND (s.clock_out_at IS NULL OR s.voided_at IS NOT NULL OR NEW.before_state->>'clockOutAt' IS NOT NULL OR NEW.before_state->>'voidedAt' IS NOT NULL OR NEW.before_state->>'clockInAt' IS DISTINCT FROM NEW.after_state->>'clockInAt')) OR
 (NEW.action='correct' AND (s.clock_out_at IS NULL OR s.voided_at IS NOT NULL OR NEW.before_state->>'clockOutAt' IS NULL OR NEW.before_state->>'voidedAt' IS NOT NULL)) OR
 (NEW.action='void' AND (s.voided_at IS NULL OR NEW.before_state->>'voidedAt' IS NOT NULL OR NEW.before_state->>'clockInAt' IS DISTINCT FROM NEW.after_state->>'clockInAt' OR NEW.before_state->>'clockOutAt' IS DISTINCT FROM NEW.after_state->>'clockOutAt'))
 THEN RAISE EXCEPTION 'Attendance receipt chain mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS staff_attendance_event_guard ON public.staff_attendance_events;
CREATE TRIGGER staff_attendance_event_guard BEFORE INSERT ON public.staff_attendance_events FOR EACH ROW EXECUTE FUNCTION public.guard_staff_attendance_event();
DO $rls$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['staff_attendance_sessions','staff_attendance_events'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_tenant_boundary',t);
  EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO desk_app USING (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid) WITH CHECK (company_id=nullif(current_setting(''app.company_id'',true),'''')::uuid)',t||'_tenant_boundary',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,desk_app',t);
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO desk_app',t);
 END LOOP;
 GRANT UPDATE(clock_in_at,clock_out_at,voided_at,version) ON public.staff_attendance_sessions TO desk_app;
END $rls$;
CREATE OR REPLACE FUNCTION public.reject_attendance_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN RAISE EXCEPTION 'Attendance events are append-only' USING ERRCODE='42501'; END $fn$;
DROP TRIGGER IF EXISTS attendance_event_immutable ON public.staff_attendance_events;
CREATE TRIGGER attendance_event_immutable BEFORE UPDATE OR DELETE ON public.staff_attendance_events FOR EACH ROW EXECUTE FUNCTION public.reject_attendance_event_mutation();
DROP TRIGGER IF EXISTS attendance_event_no_truncate ON public.staff_attendance_events;
CREATE TRIGGER attendance_event_no_truncate BEFORE TRUNCATE ON public.staff_attendance_events FOR EACH STATEMENT EXECUTE FUNCTION public.reject_attendance_event_mutation();
COMMIT;

