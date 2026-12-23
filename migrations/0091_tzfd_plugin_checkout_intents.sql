-- Provisional 0091: server-owned durable plugin checkout receipts. Never exposed to desk_app.
BEGIN;
CREATE TABLE IF NOT EXISTS public.tzfd_plugin_checkout_intents (
 id uuid PRIMARY KEY,
 company_id uuid NOT NULL REFERENCES public.companies(id),
 actor_id varchar NOT NULL REFERENCES public.users(id),
 connection_id uuid NOT NULL,
 pairing_revision text NOT NULL CHECK (pairing_revision ~ '^[0-9]{1,16}(\.[0-9]{1,6})?$'),
 request_id uuid NOT NULL,
 tier text NOT NULL CHECK (tier IN ('assistant','agent_team')),
 plan_id varchar NOT NULL REFERENCES public.plans(id),
 price_id text NOT NULL,
 amount_cents integer NOT NULL CHECK (amount_cents IN (7900,19900)),
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','completed','expired','blocked')),
 session_id text UNIQUE,
 stripe_subscription_id text UNIQUE,
 payment_intent_id text UNIQUE,
 subscription_id varchar REFERENCES public.user_subscriptions(id),
 transaction_id varchar REFERENCES public.payment_transactions(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tzfd_plugin_checkout_one_pending_company ON public.tzfd_plugin_checkout_intents(company_id) WHERE state IN ('pending','ready');
CREATE UNIQUE INDEX IF NOT EXISTS tzfd_plugin_checkout_one_pending_actor ON public.tzfd_plugin_checkout_intents(actor_id) WHERE state IN ('pending','ready');
REVOKE ALL ON public.tzfd_plugin_checkout_intents FROM PUBLIC, desk_app;
COMMIT;
