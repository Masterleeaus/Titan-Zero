# Titan Zero — current handoff

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [pricing #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native cleaning-business app; six lifecycle stages, three portals/five delivery surfaces, 43 customer roles and five commercial segments. Independent Free local plugin, technical MVP and commercial release are separate gates. Historical source and compatibility names are not current architecture.

Use [START_HERE](START_HERE.md), [technical MVP](docs/MVP_SCOPE.md), [release #473](https://github.com/Masterleeaus/Titan-Zero/issues/473) and the live GitHub issue/PR queue for current work. Read [deployment procedure](docs/DEPLOY_PROCEDURE.md), [staging acceptance](docs/MVP_STAGING_ACCEPTANCE.md), [backup](docs/BACKUP_PLAN.md) and [migration rollback](docs/MIGRATION_ROLLBACK.md) before deployment. No status or readiness inferred from old test counts, flags, routes or packages. Dated technical observations and original package records: [historical evidence](https://github.com/Masterleeaus/Titan-Zero/blob/9a8e9fe1bd51adf3dc0b3c51a0e2f7028352f340/HANDOFF.md); preserved unchanged in Git history.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Desk chatbot port: COMPLETE package (2026-11-09-r3)

> **Historical source/evidence only.** This file records a prior implementation or package; it does not authorize deployment or revive the previous product. Current product scope is [here](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md); use START_HERE and #473 for current release work.

This zip is the whole Desk working tree (desk-review). Extract it and install dependencies as usual.

## What is in it
- Chatbot port under server/modules/chatbot (wiring, workers, secrets, runtime, channels, bookings, widget, realtime, voice, commerce, and more).
- Promoted migrations: migrations/0010a_inbox.sql, 0010b_approvals.sql, 0010c_chatbot.sql. The DRAFT_ originals remain beside them.
- Draft migrations under server/modules/chatbot/db/migrations-draft/ (including 0000_bookings_tables, 0055_conversation_store_columns, 0400_lifecycle).
- Frontend: inbox and admin routes, flag-gated train and channel steps, widget build config (client/vite.widget.config.ts).
- Verification notes: server/modules/chatbot/integration/VERIFICATION*.md and the chatbot DECISIONS files.

## Flags (all default OFF; only the exact value "true" enables)
Server: CHATBOT_BUILDER_ENABLED, CHATBOT_AGENT_ENABLED, CHATBOT_BOOKINGS_ENABLED, CHATBOT_CONTENT_ENABLED, CHATBOT_WIDGET_ENABLED, CHATBOT_CHANNELS_ENABLED, CHATBOT_WORKERS_ENABLED.
Client: VITE_ENABLE_CHATBOT_INBOX, VITE_ENABLE_CHATBOT_ADMIN, VITE_ENABLE_CHATBOT_BUILDER_TRAIN, VITE_ENABLE_CHATBOT_BUILDER_CHANNEL, VITE_ENABLE_CHATBOT_BUILDER_ROUTES.
Secret: CHATBOT_SECRET_KEY (base64, 32 bytes). Required when bookings tokens are used; fails closed.

## Routes (when flags are on)
- /api/chatbot/builder, /api/chatbot/agent, /api/chatbot/bookings, /api/chatbot/content
- /api/public/chatbot/widget
- /api/chatbot/channels/:companyId/<kind>/webhook (whatsapp) and .../webhook/:accountId (telegram, messenger, instagram)
- The core /api/chatbot route is unchanged and always on.

## Migrations: production runner
scripts/run-safe-migration.mjs lists 0010a_inbox, 0010b_approvals, 0010c_chatbot, 0011_inbox_channels_and_providers and 0013_approvals_revoked_status in the order 0010, 0010a, 0011, 0010b, 0013, 0010c (owner decision O-08). The DRAFT_ originals in migrations/ are marked superseded and are not run.
The chatbot draft files under server/modules/chatbot/db/migrations-draft/ are not promoted and are not run by the runner. 0400_lifecycle.sql is superseded and creates nothing.
Bookings token CHECK (chatbot_booking_settings_token_chk) was relaxed on 2026-11-09 so the versioned sealed-string form saves. Legacy three-column rows remain valid.

## Decisions made by the owner (see the checklist decision log, 2026-11-08 and 2026-11-09)
- Core /api/chatbot route stays always on.
- hasHumanAgents: true when the company has an active agent-role user (no plan flag exists yet).
- Realtime transport is SSE.
- Sealed secrets use the versioned string format "v<n>:iv:tag:ciphertext"; the key version is the prefix.
- PaymentStatus widened with 'expired'; events structured actions gain 'expired'; proposals expire after 24 hours and the sweep runs in the events worker.
- Order lifecycle history goes into chatbot_commerce_order_events (0400 draft superseded).
- Channel webhook URLs keep the company id in the path.
- Messenger/Instagram GET challenge design confirmed.
- Marketplace spend caps kept: 20% per price change, 500000 minor units per batch.
- Voice demo timer ported (30 seconds per day); voice credit rate still open.
- Calendly tokens carry a key version (v1); key registry built.

## Tests (2026-11-09 r3 sweep)
- 74 chatbot test files: 1638 tests, 1630 passing, 0 failing, 8 skipped (the skipped ones need Postgres and run in the harness).
- Harness (local Postgres 16): all 16 drafts apply; money-gaps suite 35 of 35 after gap-draft.sql is applied; bookings CHECK probe passes for all three valid states and rejects partial IV/tag.
- Widget build (vite, scratch copy): titan-chat.js builds, 13.6 kB; publicDir is off so only the bundle ships.
- Express smoke (scratch copy, no database): server boots to the point of needing a database; route order confirmed for channels (403 from channel router, not 401 from core).

## Known gaps (not fixed in r3; chatbot flags stay OFF by default)
- Agent surface (CHATBOT_AGENT_ENABLED): no staff identity resolver exists, so agent calls answer 401.
- Channels and widget (CHATBOT_CHANNELS_ENABLED, CHATBOT_WIDGET_ENABLED): the reply path is wired (wiring/reply-stack.ts), but the tables it needs exist only as drafts (db/migrations-draft) and the channel outbox drain is not started. Keep the flags off until both are done. Model ids come from CHATBOT_REPLY_MODEL_OPENAI / _ANTHROPIC / _GEMINI.
- CHATBOT_TELEGRAM_CHANNEL_ENABLED is defined in contracts/flags.ts but the telegram router is still gated only by CHATBOT_CHANNELS_ENABLED.
- Workers: built at boot in server/routes/core/chatbot-wiring-routes.ts through workers/boot.ts. The expiry sweep, the outbox drain (webhooks, behind CHATBOT_OUTBOUND_WEBHOOKS_ENABLED) and the voice-call quota sweep run when CHATBOT_WORKERS_ENABLED is "true".
- Voice-call service: constructed at boot with fail-closed ports (voice-call/unconfigured.ts). No call can start until an owner-chosen CallProvider, CreditLedger, plan lookup and credential source are wired.
- Webhook dispatch: no caller in server/ yet; the pinned default applies when http is not passed.
- BNPL (commerce/money/bnpl*): status names, webhook body fields, rejected-webhook storage, replay and cancel idempotency differ from the PHP source. Decisions needed.
- Object-form secret writers converted in r3 (calendar-secrets, retry stores, conversational credentials); the Drizzle paths for those were tested with a stand-in db, not Postgres.

## Open items that need the owner
- O-05: voice credit rate (lives in the external Entity driver, not in this upload).
- O-10: Cal.com list-bookings API version (code 2026-05-01; no official source confirmed it; the P4 create and cancel entries have the same gap).
- O-24: confirm the public webhook URL before any provider is configured (decision W-46 recorded).
- BNPL mismatches listed above.
- Demo-seconds limit value for voice_call_demo_seconds_limit.
- Confirm the human-agent rule and the plan field when one exists.

## Not verified
- Channel webhooks against real providers (Telegram, WhatsApp/Twilio, Messenger, Instagram).
- Full Express boot with a database (needs Postgres and seed data).
- Full repo type check (tsc) — not run on this machine; narrow checks only.
