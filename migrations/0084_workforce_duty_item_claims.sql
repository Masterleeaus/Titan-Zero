-- #489 / #1218: durable per-source claim for Agent Team duty drafts.
-- One row per company, duty, source record (quote or invoice id) and exact draft payload hash. A duty run claims a
-- row in one statement before it stages a draft or asks for approval; a second run inside the repeat window gets no
-- row back and leaves that draft out. A changed payload (for example a new balance) is a new row. This is the
-- repeat rule only, not send idempotency: sends keep their own receipt contract.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Duty item claims require restricted desk_app';
 END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.workforce_duty_item_claims (
 company_id uuid NOT NULL,
 duty text NOT NULL CHECK (duty IN ('quiet-quote-follow-up','overdue-reminders')),
 source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 128),
 params_sha256 text NOT NULL CHECK (params_sha256 ~ '^[0-9a-f]{64}$'),
 run_id text NOT NULL CHECK (length(run_id) BETWEEN 1 AND 128),
 claimed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (company_id, duty, source_id, params_sha256)
);
CREATE INDEX IF NOT EXISTS workforce_duty_item_claims_recent
 ON public.workforce_duty_item_claims (company_id, duty, claimed_at);
ALTER TABLE public.workforce_duty_item_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workforce_duty_item_claims FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workforce_duty_item_claims_tenant ON public.workforce_duty_item_claims;
CREATE POLICY workforce_duty_item_claims_tenant ON public.workforce_duty_item_claims FOR ALL TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.workforce_duty_item_claims FROM PUBLIC, desk_app;
GRANT SELECT ON public.workforce_duty_item_claims TO desk_app;
GRANT INSERT (company_id, duty, source_id, params_sha256, run_id) ON public.workforce_duty_item_claims TO desk_app;
GRANT UPDATE (claimed_at, run_id) ON public.workforce_duty_item_claims TO desk_app;
-- A run gives back only its own claim, and only when nothing came of the draft (see duty-item-claims.ts release).
GRANT DELETE ON public.workforce_duty_item_claims TO desk_app;
COMMIT;
