-- #489 / #1218: durable send record for approved Agent Team customer emails.
-- One row per company and canonical call key. The row is written and committed in its own tenant transaction before
-- the email provider is called, outside the action journal transaction, so a rollback there cannot erase it. A key
-- with a row is never sent again: a repeat returns the recorded receipt, or 'unknown' when the first attempt did not
-- finish. The row keeps a digest of the message, never the address or body, and the human who approved the send.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
  RAISE EXCEPTION 'Customer email outbox requires restricted desk_app';
 END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.workforce_customer_email_outbox (
 company_id uuid NOT NULL,
 idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
 payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
 approved_by text NOT NULL CHECK (length(approved_by) BETWEEN 1 AND 200),
 status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed','sent','rejected','unknown')),
 provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 256),
 claimed_at timestamptz NOT NULL DEFAULT now(),
 settled_at timestamptz,
 PRIMARY KEY (company_id, idempotency_key),
 CHECK ((status = 'sent') = (provider_message_id IS NOT NULL)),
 CHECK ((status = 'claimed') = (settled_at IS NULL))
);
-- A row is settled once, from 'claimed'. Its key, digest and approver never change.
CREATE OR REPLACE FUNCTION public.workforce_customer_email_outbox_settle_once() RETURNS trigger
 LANGUAGE plpgsql AS $fn$
BEGIN
 IF OLD.status <> 'claimed' THEN
  RAISE EXCEPTION 'customer email outbox row is already settled' USING ERRCODE='55000';
 END IF;
 IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.payload_sha256 IS DISTINCT FROM OLD.payload_sha256 OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN
  RAISE EXCEPTION 'customer email outbox identity is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS workforce_customer_email_outbox_settle_once ON public.workforce_customer_email_outbox;
CREATE TRIGGER workforce_customer_email_outbox_settle_once BEFORE UPDATE ON public.workforce_customer_email_outbox
 FOR EACH ROW EXECUTE FUNCTION public.workforce_customer_email_outbox_settle_once();
ALTER TABLE public.workforce_customer_email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workforce_customer_email_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workforce_customer_email_outbox_tenant ON public.workforce_customer_email_outbox;
CREATE POLICY workforce_customer_email_outbox_tenant ON public.workforce_customer_email_outbox FOR ALL TO desk_app
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.workforce_customer_email_outbox FROM PUBLIC, desk_app;
GRANT SELECT ON public.workforce_customer_email_outbox TO desk_app;
GRANT INSERT (company_id, idempotency_key, payload_sha256, approved_by) ON public.workforce_customer_email_outbox TO desk_app;
GRANT UPDATE (status, provider_message_id, settled_at) ON public.workforce_customer_email_outbox TO desk_app;
COMMIT;
