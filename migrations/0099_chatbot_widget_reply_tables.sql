-- #788 step 2b: the tables the public text chat widget needs to answer, promoted from the chatbot drafts
-- server/modules/chatbot/db/migrations-draft/0201_widget.sql and 0050_runtime.sql.
--
-- widget_chatbot_configs  public settings for one chatbot. chatbot_id references chatbots(company_id, id), so a
--                         widget can only point at a chatbot of its own business. public_id is unique across all
--                         businesses: the public routes resolve the business from it, so it must name one row.
-- widget_embed_keys       per-business signing keys for embed tokens, stored sealed (never plaintext).
-- widget_rate_limits      shared request counters per business (server/modules/chatbot/widget/rate-limit-store.ts).
-- chatbot_reply_turns     one claim per visitor message, so a retried message is answered once (db/runtime.ts).
-- chatbot_staff_drafts    a staff member's unsent reply in a conversation (db/runtime.ts).
--
-- Row-level security follows 0031: the restricted desk_app role sees only rows whose company_id equals
-- app.company_id. The role running this migration keeps access for the public lookup by public_id.
-- Reapplying changes nothing. Rollback: 0099_chatbot_widget_reply_tables.down.sql refuses while a widget, key or staff draft exists.
BEGIN;
DO $guard$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls)
 OR to_regclass('public.chatbots') IS NULL OR to_regclass('public.chatbot_conversations') IS NULL THEN
  RAISE EXCEPTION 'Chat widget tables require the restricted business boundary and the chatbot tables';
 END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.widget_chatbot_configs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 chatbot_id varchar NOT NULL,
 public_id uuid NOT NULL,
 title varchar(200) NOT NULL,
 welcome_message text NOT NULL DEFAULT '',
 launcher_text varchar(120),
 primary_color varchar(7) NOT NULL DEFAULT '#763ed1',
 launcher_position varchar(16) NOT NULL DEFAULT 'bottom-right',
 language varchar(16) NOT NULL DEFAULT 'en',
 voice_enabled boolean NOT NULL DEFAULT false,
 generative_ui_enabled boolean NOT NULL DEFAULT false,
 allowed_origins jsonb NOT NULL DEFAULT '[]'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT widget_chatbot_configs_position_chk CHECK (launcher_position IN ('bottom-left','bottom-right')),
 CONSTRAINT widget_chatbot_configs_color_chk CHECK (primary_color ~ '^#[0-9a-fA-F]{6}$'),
 CONSTRAINT widget_chatbot_configs_origins_chk CHECK (jsonb_typeof(allowed_origins)='array'),
 CONSTRAINT widget_chatbot_configs_chatbot_fk FOREIGN KEY (company_id, chatbot_id)
  REFERENCES public.chatbots (company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS widget_chatbot_configs_company_public_uidx ON public.widget_chatbot_configs (company_id, public_id);
CREATE UNIQUE INDEX IF NOT EXISTS widget_chatbot_configs_public_id_idx ON public.widget_chatbot_configs (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS widget_chatbot_configs_company_chatbot_uidx ON public.widget_chatbot_configs (company_id, chatbot_id);
CREATE INDEX IF NOT EXISTS widget_chatbot_configs_company_idx ON public.widget_chatbot_configs (company_id);

CREATE TABLE IF NOT EXISTS public.widget_embed_keys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL,
 key_id varchar(64) NOT NULL,
 sealed jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS widget_embed_keys_company_key_uidx ON public.widget_embed_keys (company_id, key_id);
CREATE INDEX IF NOT EXISTS widget_embed_keys_company_idx ON public.widget_embed_keys (company_id);

CREATE TABLE IF NOT EXISTS public.widget_rate_limits (
 company_id uuid NOT NULL,
 bucket_key varchar(255) NOT NULL,
 window_start_ms bigint NOT NULL,
 hits integer NOT NULL,
 CONSTRAINT widget_rate_limits_company_bucket_pk PRIMARY KEY (company_id, bucket_key)
);
CREATE INDEX IF NOT EXISTS widget_rate_limits_company_idx ON public.widget_rate_limits (company_id);

CREATE TABLE IF NOT EXISTS public.chatbot_reply_turns (
 company_id uuid NOT NULL,
 conversation_id varchar(191) NOT NULL,
 turn_key varchar(191) NOT NULL,
 state varchar(16) NOT NULL,
 message_id varchar(191),
 claimed_at timestamptz NOT NULL,
 completed_at timestamptz,
 CONSTRAINT chatbot_reply_turns_pk PRIMARY KEY (company_id, conversation_id, turn_key),
 CONSTRAINT chatbot_reply_turns_state_check CHECK (state IN ('pending','done')),
 CONSTRAINT chatbot_reply_turns_company_conversation_fk
  FOREIGN KEY (company_id, conversation_id) REFERENCES public.chatbot_conversations (company_id, id)
);
CREATE INDEX IF NOT EXISTS chatbot_reply_turns_company_idx ON public.chatbot_reply_turns (company_id);

CREATE TABLE IF NOT EXISTS public.chatbot_staff_drafts (
 company_id uuid NOT NULL,
 id varchar(191) NOT NULL,
 conversation_id varchar(191) NOT NULL,
 staff_id varchar(191) NOT NULL DEFAULT '',
 content text,
 attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT chatbot_staff_drafts_pk PRIMARY KEY (company_id, id),
 CONSTRAINT chatbot_staff_drafts_company_conversation_fk
  FOREIGN KEY (company_id, conversation_id) REFERENCES public.chatbot_conversations (company_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS chatbot_staff_drafts_company_conversation_staff_uidx
 ON public.chatbot_staff_drafts (company_id, conversation_id, staff_id);

DO $rls$
DECLARE t text; app_role text := current_user;
BEGIN
 FOREACH t IN ARRAY ARRAY['widget_chatbot_configs','widget_embed_keys','widget_rate_limits','chatbot_reply_turns','chatbot_staff_drafts'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_tenant_boundary', t);
  EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO desk_app USING (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid)',
   t || '_tenant_boundary', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_app_role_access', t);
  IF app_role <> 'desk_app' THEN
   EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING (true) WITH CHECK (true)', t || '_app_role_access', t, app_role);
  END IF;
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO desk_app', t);
 END LOOP;
END $rls$;
COMMIT;
