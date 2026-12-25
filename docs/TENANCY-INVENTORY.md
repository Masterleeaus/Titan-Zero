# Desk tenancy inventory

Status: classification for review. Schema columns (`shared/schema.ts`) and the draft `migrations/DRAFT_companies_foundation.sql` add nullable `company_id` and `companies`; nothing is applied and no route is changed.
Source: `shared/schema.ts`, 138 `pgTable` declarations, including job_cost_assessments introduced by migration 0064. The check is
`tests/infrastructure/tenancy-inventory.test.mjs`. Migration steps are in
`migrations/DRAFT_company_scope.sql`. The eight tenant tables from `DRAFT_chatbot.sql` and the workforce drafts are protected by row-level security in `migrations/DRAFT_company_scope_extension.sql`. A tenant table counts as covered if either draft protects it (decision 12).

## Coverage by draft

- Tenant tables (107): all accounted for by the draft or numbered migration coverage inventory. 55 by `DRAFT_company_scope.sql` (its backfill is blocked on decision D1), 8 by `DRAFT_company_scope_extension.sql`, 39 by `migrations/0014_workforce_tool_tables.sql`, 1 by `migrations/0015_company_quiet_hours.sql`, 1 by `migrations/0017_user_company_memberships.sql`, and 1 by `migrations/0046_business_services.sql` (active catalogue creation and restricted-role RLS), and 2 by `migrations/0048_service_invoices.sql` (company-scoped invoices and append-only payment receipts). Migration `0079_service_invoice_payment_evidence.sql` adds required tenant-scoped receipt date, reference, evidence note, and staff attribution to new recorded receipts; legacy rows remain unverified until reconciled. The 39 workforce tool tables are not in any archived draft. Their own migration creates each one with `company_id uuid NOT NULL REFERENCES companies(id)`, so they need no backfill and no STEP A-D work. The coverage test reads 0014 and 0015 for this. `company_quiet_hours` has `company_id` as its primary key, so it also needs no backfill. Row-level security for it is not in 0015; it is still open under the tenancy plan.
- Not covered by any draft, by class: the 11 ambiguous tables (`users`, `otp_verifications`, `synced_voices`, `phone_numbers`, `notifications`, `prompt_templates`, `audit_logs`, `payment_webhook_queue`, `plivo_phone_numbers`, `demo_sessions`, `phone_release_retry_queue`) and the 16 global tables. `companies` is the root.
- Open gap: `users.company_id` is the source for every backfill and its value mapping is still open (D1).

## Classes

- **tenant**: holds one company's data. Gets `company_id` (nullable first, then backfilled, then FK, then NOT NULL). The parent column shows the backfill source.
- **global**: platform catalogue, shared credential pool, or site config. No `company_id`.
- **ambiguous**: the owner cannot be decided from the schema. Not drafted until a decision is made.
- **root**: the tenant registry itself (`companies`). It is not company-owned, so it has no `company_id`.

## Counts

- tenant: 110
- global: 16
- ambiguous: 11
- root: 1 (companies)
- total: 138

## Table classification

| # | table | class | parent (backfill source) | notes |
|---|---|---|---|---|
| 1 | users | ambiguous | - | Tenant root. Holds free-text `company`, not an id. Decision D1. |
| 2 | otp_verifications | ambiguous | - | Pre-auth, keyed by email, no user_id. |
| 3 | refresh_tokens | tenant | users.id via user_id | Read during login before the tenant is set; keep on the plain pool. |
| 4 | eleven_labs_credentials | global | - | Platform API-key pool; no owner column. |
| 5 | synced_voices | ambiguous | - | credential_id is a pool row; public_owner_id has no FK. |
| 6 | agents | tenant | users.id via user_id | user_id NOT NULL -> users |
| 7 | knowledge_base | tenant | users.id via user_id | user_id NOT NULL -> users |
| 8 | incoming_agents | tenant | users.id via user_id | user_id NOT NULL -> users |
| 9 | phone_numbers | ambiguous | - | user_id NULL for system pool numbers. |
| 10 | incoming_connections | tenant | users.id via user_id | user_id NOT NULL -> users |
| 11 | campaigns | tenant | users.id via user_id | user_id NOT NULL -> users |
| 12 | contacts | tenant | campaigns.id via campaign_id | Child of campaigns. |
| 13 | calls | tenant | users.id via user_id, campaigns.id via campaign_id, incoming_connections.id via incoming_connection_id, website_widgets.id via widget_id | user_id nullable. Fallbacks: campaign, incoming connection, widget (widget_id has no FK). |
| 14 | credit_transactions | tenant | users.id via user_id | user_id NOT NULL -> users |
| 15 | tools | tenant | users.id via user_id | user_id NOT NULL -> users |
| 16 | voices | tenant | users.id via user_id | user_id NOT NULL -> users |
| 17 | plans | global | - | Plan catalogue. |
| 18 | global_settings | global | - | Key/value platform configuration; updated_by only. |
| 19 | company_quiet_hours | tenant | companies.id via company_id | Migration 0015. New table, no backfill. company_id is the primary key; no FK (no applied companies table). |
| 20 | user_company_memberships | tenant | companies.id via company_id | Migration 0017 (issue #130). New table, no backfill from this file. Links users to companies (many-to-many). FK user_id to users.id; no FK to companies. |
| 21 | llm_models | global | - | Model catalogue. |
| 22 | supported_languages | global | - | Language catalogue. |
| 23 | credit_packages | global | - | Credit package catalogue. |
| 24 | user_subscriptions | tenant | users.id via user_id | user_id NOT NULL -> users |
| 25 | phone_number_rentals | tenant | users.id via user_id | user_id NOT NULL -> users |
| 26 | usage_records | tenant | users.id via user_id | user_id NOT NULL -> users |
| 27 | webhooks | tenant | users.id via user_id | Legacy table (Drizzle legacyWebhooks). |
| 28 | webhook_deliveries | tenant | webhooks.id via webhook_id | Child of legacy webhooks. |
| 29 | notifications | ambiguous | - | user_id NULL for broadcast notifications. |
| 30 | email_templates | global | - | Platform email templates; no owner column. |
| 31 | prompt_templates | ambiguous | - | user_id NULL marks a system template. |
| 32 | agent_versions | tenant | agents.id via agent_id | Child of agents. |
| 33 | audit_logs | ambiguous | - | user_id nullable; platform-wide and tenant audit mixed. |
| 34 | platform_languages | global | - | Language catalogue. |
| 35 | twilio_countries | global | - | Country catalogue. |
| 36 | user_knowledge_storage_limits | tenant | users.id via user_id | user_id NOT NULL -> users |
| 37 | knowledge_chunks | tenant | users.id via user_id | Has user_id and knowledge_base_id; uses user_id. |
| 38 | knowledge_processing_queue | tenant | users.id via user_id | user_id NOT NULL -> users |
| 39 | flows | tenant | users.id via user_id | is_template rows may be platform-wide; confirm before backfill. |
| 40 | flow_executions | tenant | flows.id via flow_id | Child of flows. |
| 41 | flow_test_queue | tenant | users.id via user_id | user_id NOT NULL -> users |
| 42 | webhook_subscriptions | tenant | users.id via user_id | user_id NOT NULL -> users |
| 43 | webhook_logs | tenant | webhook_subscriptions.id via webhook_id | Drizzle webhookDeliveryLogs. webhook_id nullable; NULL rows have no parent. |
| 44 | appointments | tenant | users.id via user_id | user_id NOT NULL -> users |
| 45 | appointment_settings | tenant | users.id via user_id | user_id NOT NULL -> users |
| 46 | forms | tenant | users.id via user_id | user_id NOT NULL -> users |
| 47 | form_fields | tenant | forms.id via form_id | Child of forms. |
| 48 | form_submissions | tenant | forms.id via form_id | Child of forms. |
| 49 | seo_settings | global | - | Site-wide SEO settings; updated_by only. |
| 50 | analytics_scripts | global | - | Site-wide script injection; updated_by only. |
| 51 | payment_transactions | tenant | users.id via user_id | user_id NOT NULL -> users |
| 52 | refunds | tenant | users.id via user_id | user_id NOT NULL -> users |
| 53 | invoices | tenant | users.id via user_id | user_id NOT NULL -> users |
| 54 | payment_webhook_queue | ambiguous | - | user_id nullable; gateway events can arrive before the user is resolved. |
| 55 | email_notification_settings | global | - | Platform event config; updated_by only. |
| 56 | banned_words | global | - | Platform moderation list; created_by only. |
| 57 | content_violations | tenant | users.id via user_id | user_id NOT NULL -> users |
| 58 | openai_credentials | global | - | Platform API-key pool; no owner column. |
| 59 | plivo_credentials | global | - | Platform provider credentials; no owner column. |
| 60 | plivo_phone_numbers | ambiguous | - | user_id nullable; pool rows likely unowned, as in phone_numbers. |
| 61 | plivo_calls | tenant | users.id via user_id, campaigns.id via campaign_id, agents.id via agent_id | user_id nullable. Fallbacks: campaign, agent. |
| 62 | campaign_jobs | tenant | campaigns.id via campaign_id | Child of campaigns. |
| 63 | plivo_phone_pricing | global | - | Price catalogue. |
| 64 | user_kyc_documents | tenant | users.id via user_id | user_id NOT NULL -> users |
| 65 | twilio_openai_calls | tenant | users.id via user_id, campaigns.id via campaign_id, agents.id via agent_id | user_id nullable. Fallbacks: campaign, agent. |
| 66 | demo_sessions | ambiguous | - | Anonymous public demo; no owner. |
| 67 | lead_stages | tenant | users.id via user_id | is_default rows may be platform defaults; confirm. |
| 68 | leads | tenant | users.id via user_id | user_id NOT NULL -> users |
| 69 | lead_notes | tenant | users.id via user_id | user_id NOT NULL -> users |
| 70 | lead_activities | tenant | users.id via user_id | user_id NOT NULL -> users |
| 71 | crm_category_preferences | tenant | users.id via user_id | user_id NOT NULL -> users |
| 72 | website_widgets | tenant | users.id via user_id | user_id NOT NULL -> users |
| 73 | widget_call_sessions | tenant | users.id via user_id | user_id NOT NULL -> users |
| 74 | api_keys | tenant | users.id via user_id | Looked up by hashed secret before the tenant is known; that lookup stays on the plain pool. |
| 75 | api_audit_logs | tenant | users.id via user_id | user_id NOT NULL -> users |
| 76 | api_rate_limits | tenant | api_keys.id via api_key_id | Child of api_keys. |
| 77 | sip_trunks | tenant | users.id via user_id | user_id NOT NULL -> users |
| 78 | sip_phone_numbers | tenant | users.id via user_id | user_id NOT NULL -> users |
| 79 | sip_calls | tenant | users.id via user_id | user_id NOT NULL; campaign_id has no cascade. |
| 80 | user_addresses | tenant | users.id via user_id | user_id NOT NULL -> users |
| 81 | user_feedback | tenant | users.id via user_id | user_id NOT NULL -> users |
| 82 | google_calendar_credentials | tenant | users.id via user_id | user_id NOT NULL -> users |
| 83 | google_sheets_credentials | tenant | users.id via user_id | user_id NOT NULL -> users |
| 84 | phone_release_retry_queue | ambiguous | - | user_id nullable; phone_number_id has no FK. |
| 85 | companies | root | - | Tenant registry (D1). Added in the schema and in DRAFT_companies_foundation.sql. No company_id on itself. |
| 86 | chatbots | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; composite unique (company_id, id). |
| 87 | chatbot_conversations | tenant | chatbots.id via chatbot_id | Composite FK (company_id, chatbot_id) to chatbots. New table, no backfill. |
| 88 | chatbot_messages | tenant | chatbot_conversations.id via conversation_id | Composite FK (company_id, conversation_id) to chatbot_conversations. New table, no backfill. |
| 89 | workforce_runs | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; no FK. |
| 90 | workforce_tasks | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; no FK. |
| 91 | workforce_tool_calls | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; no FK. |
| 92 | workforce_audit_events | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; append-only; no FK. |
| 93 | workforce_agents | tenant | companies.id via company_id | New table, no backfill. company_id NOT NULL; PK (company_id, id); no FK. |
| 94 | business_services | tenant | companies.id via company_id | Migration 0046. Company FK, NOT NULL tenant ID, scoped RLS, SELECT/INSERT/UPDATE only for desk_app. Archive rather than delete. |
| 95 | clients | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 96 | client_merge_suggestions | tenant | clients.id via client_id, clients.id via duplicate_client_id | Workforce table (0014). New table, no backfill. Composite FKs to clients. |
| 97 | properties | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 98 | property_contacts | tenant | properties.id via property_id, clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 99 | property_issues | tenant | properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FK to properties. |
| 100 | work_orders | tenant | clients.id via client_id, properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 101 | job_cost_assessments | tenant | work_orders.id via work_order_id | Migration 0064. New table; composite tenant FK, restricted RLS and no backfill. |
| 102 | workforce_job_requirements | tenant | work_orders.id via work_order_id | Migration 0068. Job-specific requirements; composite tenant FK and restricted RLS. |
| 103 | workforce_staff_credentials | tenant | companies.id via company_id | Migration 0068. Human-attested credential evidence; restricted RLS. |
| 104 | visits | tenant | work_orders.id via work_order_id | Workforce table (0014). New table, no backfill. Composite FK to work_orders. |
| 105 | visit_checklist_items | tenant | visits.id via visit_id | Workforce table (0014). New table, no backfill. Composite FK to visits. |
| 106 | visit_media | tenant | visits.id via visit_id | Workforce table (0014). New table, no backfill. Composite FK to visits. |
| 107 | job_notes | tenant | work_orders.id via work_order_id, visits.id via visit_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 108 | job_signoffs | tenant | visits.id via visit_id | Workforce table (0014). New table, no backfill. Composite FK to visits. |
| 109 | job_material_lines | tenant | work_orders.id via work_order_id | Workforce table (0014). New table, no backfill. Composite FK to work_orders. |
| 110 | inventory_items | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 111 | purchase_orders | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 112 | supplier_bills | tenant | purchase_orders.id via purchase_order_id | Workforce table (0014). New table, no backfill. Composite FK to purchase_orders. |
| 113 | end_of_lease_checklists | tenant | properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FK to properties. |
| 114 | crew_rosters | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 115 | timesheets | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 116 | timesheet_flags | tenant | timesheets.id via timesheet_id | Workforce table (0014). New table, no backfill. Composite FK to timesheets. |
| 117 | staff_tasks | tenant | work_orders.id via work_order_id, visits.id via visit_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 118 | business_hours | tenant | companies.id via company_id | Workforce table (0014). New table, no backfill. company_id NOT NULL; no parent FK. |
| 119 | service_agreements | tenant | clients.id via client_id, properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 120 | maintenance_plans | tenant | clients.id via client_id, properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 121 | estimates | tenant | clients.id via client_id, properties.id via property_id, work_orders.id via work_order_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 122 | service_invoices | tenant | companies.id via company_id; estimates.id via quote_id; work_orders.id via work_order_id; clients.id via client_id | Migration 0048. Company-scoped RLS; unique quote/job references, immutable price snapshot and receipt-backed balance. |
| 123 | service_invoice_payments | tenant | service_invoices.id via invoice_id and company_id | Migrations 0048 and 0079. Composite invoice FK, restricted tenant access, append-only receipts and unique replay key; new receipts require date, reference, checked evidence note and staff attribution. Legacy rows remain present but unverified. |
| 124 | quote_requests | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 125 | opportunities | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 126 | disputes | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 127 | collection_notes | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 128 | reviews | tenant | clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FK to clients. |
| 129 | review_alerts | tenant | reviews.id via review_id | Workforce table (0014). New table, no backfill. Composite FK to reviews. |
| 130 | feedback_responses | tenant | visits.id via visit_id, clients.id via client_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 131 | complaints | tenant | clients.id via client_id, properties.id via property_id, work_orders.id via work_order_id | Workforce table (0014). New table, no backfill. Composite FKs. |
| 132 | compliance_certificates | tenant | properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FK to properties. |
| 133 | compliance_documents | tenant | properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FK to properties. |
| 134 | pool_profiles | tenant | properties.id via property_id | Workforce table (0014). New table, no backfill. Composite FK to properties. |
| 135 | pool_equipment | tenant | pool_profiles.id via pool_profile_id | Workforce table (0014). New table, no backfill. Composite FK to pool_profiles. |
| 136 | pool_equipment_faults | tenant | pool_equipment.id via pool_equipment_id | Workforce table (0014). New table, no backfill. Composite FK to pool_equipment. |
| 137 | water_tests | tenant | pool_profiles.id via pool_profile_id | Workforce table (0014). New table, no backfill. Composite FK to pool_profiles. |
| 138 | water_test_results | tenant | water_tests.id via water_test_id, pool_profiles.id via pool_profile_id | Workforce table (0014). New table, no backfill. Composite FKs. |

## Blockers

- **B1 JWT claim (not decided).** `server/middleware/auth.ts` signs `{ userId, role }` at lines 198 and 326. The tenant value is taken from `req.user.company_id`, and auth sets `req.user` to `{ id, role }` only (line 52). The claim name and its source are not chosen. Do not guess them. `hybrid-auth.ts` team sessions need the same claim.
- **B2 Migration journal mismatch.** `migrations/meta/_journal.json` has 7 entries. The last is `0006_cultured_purifiers`, and no file has that tag (the file is `0006_add_default_campaign_type.sql`). `0007` and `0010` are on disk but not journaled. `scripts/run-safe-migration.mjs` names `008_...` and `009_...`, which are not on disk. The DRAFT must not be added to the runner until this is reconciled.
- **B3 No applied companies table.** The FK target is created only in `migrations/DRAFT_companies_foundation.sql`, which is not applied. `users.company` is free text, so there is no UUID to backfill `users.company_id` from (D1). The nullable `users.company_id` column is resolved in that draft; the FK to `companies` is deliberately not added.
- **B4 Type conflict across drafts.** `migrations/DRAFT_approvals.sql` and `migrations/DRAFT_chatbot.sql` declare `company_id varchar`. This draft and `withTenant` use `uuid`. One type has to win before any of them runs.
- **B5 Parents not found.** `calls` rows with NULL `user_id`, `campaign_id`, `incoming_connection_id` and an unmatched `widget_id` (no FK). `plivo_calls` and `twilio_openai_calls` with NULL user, campaign and agent. `webhook_logs` with NULL `webhook_id`. The 11 ambiguous tables have no parent by design. Step B3 lists the remaining counts.

## Decisions for review

- **D1** Company id source: a new `companies` table with a generated UUID per company (drafted in `migrations/DRAFT_companies_foundation.sql`), mapped from `users.company` text, or one company per user. Not chosen.
- **D2** The 11 ambiguous tables stay unscoped until a decision. The default is no `company_id`.
- **D3** FK delete behaviour is the default (NO ACTION). Not chosen.
- **D4** Indexes use CONCURRENTLY, so the runner must not wrap them in a transaction.
- **D5** `calls` falls back to `website_widgets` through `widget_id`. This is a join on a column with no FK.

## withTenant() bypass list (issue #252, 2026-11-18)

Method: every non-test, non-DRAFT `.ts` file under `server/` that imports the db handle or a pg pool, and whose text does not mention `withTenant`. The same rule runs in `tests/infrastructure/withtenant-bypass-ratchet.test.mjs`, which fails on any file not in `tests/infrastructure/withtenant-bypass-baseline.json`. The baseline holds 156 files.

Check by hand: `grep -rlE "import .*\b(db|pool)\b.* from" server --include=*.ts | xargs grep -L withTenant`

Groups (counts from the baseline; a file can appear in more than one group):

- Routes: about 71 files. Most are under `server/routes/webhook-modules/` (18), `server/routes/flow-automation/` (13), `server/routes/` (11), `server/routes/core/` (8), `server/routes/admin/` (8), and the engine route folders for Twilio, Plivo and Plivo-ElevenLabs (8 in total).
- WebSocket and voice streams: 19 files, including `server/routes/core/twilio-stream-upgrade.ts`, `server/routes/webhook-modules/elevenlabs-stream.ts`, `server/engines/plivo/routes/plivo-stream.ts`, `server/engines/twilio-openai/routes/twilio-openai-stream.ts`, `server/infrastructure/websocket/connection-manager.ts`, and `server/modules/widget/public-widget-routes.ts`.
- Workers, schedulers and jobs: about 21 files, including `server/services/campaign-scheduler.ts`, `server/services/campaign-executor.ts`, `server/services/webhook-retry-service.ts`, `server/services/phone-release-retry-worker.ts`, `server/services/phone-billing-cron.ts`, `server/services/credit-backfill-monitor.ts`, and `server/infrastructure/queue/campaign-recovery.service.ts`.
- Pre-tenant resolution (exceptions, must stay on the plain pool): `server/middleware/team-member-company.ts` (resolves the company from the parent user, so the company is not yet known). The refresh-token and API-key lookups in the tenancy table above are the same kind.

Converted in this change:

- `server/routes/flow-automation/shared.ts`, `validateWorkingHours`: the appointment-settings read now runs inside `withTenantTransaction` (the Drizzle variant of `withTenant`, from `server/infrastructure/database/tenant-transaction.ts`). It sets `app.company_id` but does not switch role, so it is weaker than `withTenant`. Test: `tests/infrastructure/flow-working-hours-tenant.test.mjs`.

Not converted, and why: the routes and workers above need a company id that is not in scope at their entry point (for example, a webhook carries a provider id, not a company). Each one needs its company resolved first, and that is a separate change per surface.

## Postgres isolation coverage (issue #127, 2026-11-18)

Premise correction: the issue says only Marketing and Inbox have a Postgres tenant-isolation check. On origin/main, `.github/workflows/pr-checks.yml` runs four such jobs: `marketing-postgres`, `inbox-postgres`, `tenant-postgres` (Settings, memberships, chatbot, workforce, scheduled booking mirror) and `approvals-postgres`.

Measured: 228 tables declare a `company_id` column (shared schema plus module files). 53 are named by a test under `tests/postgres/`. 175 are not, and they are listed in `tests/infrastructure/tenant-isolation-coverage-baseline.json`. The ratchet test `tests/infrastructure/tenant-isolation-coverage.test.mjs` fails on any new uncovered table and on baseline entries that become covered.

Limits: the check is a text match on the table name, so a mention counts. Tenant tables that key on `user_id` with no `company_id` column (the 104 tenant rows above, minus the company-keyed ones) are not in this count. Connector tables from #349 to #353 are on other branches, not on main, so they are not counted.

## Reconciliation and decision log (issue #250, 2026-11-18)

Checked on origin/main at a215fe9.

### Count

- `shared/schema.ts` declares 138 `pgTable` tables. The issue text says 91, which is stale. The 138 rows in the table above (110 tenant, 16 global, 11 ambiguous, 1 root) match the file.
- Module-owned tables outside `shared/schema.ts`: 115 `pgTable` declarations in 27 files under `server/modules/` (26 files under `chatbot/`, 1 file under `approvals/`). No tables in `plugins/` or `packages/`. No name clashes with `shared/schema.ts`.
- Migrations: 25 top-level `.sql` files in `migrations/`. `migrations/archive/` holds 25 `DRAFT_*.sql` files and a `README.md`. `migrations/candidates/` holds 4 files.

### Migration source gap (blocker)

- 7 of the 115 module tables have a `CREATE TABLE` in a migration: `approval_rules`, `approvals`, `chatbot_booking_reminder_attempts`, `chatbot_booking_reminder_sends`, `chatbot_event_outbox`, `chatbot_webhook_deliveries`, `chatbot_webhook_subscriptions`.
- The other 108 exist only as Drizzle declarations. Examples: `chatbot_commerce_orders`, `chatbot_carts`, `commerce_payment_intents`, `widget_embed_keys`. No SQL file in `migrations/` or `archive/` creates them. Production refuses `db:push`, so these tables have no reviewed route to production. This must be resolved before #251 can cover them.
- At the original inventory snapshot, 81 of 132 schema tables lacked a `CREATE TABLE` in a migration file. This is historical, not a current migration coverage count.

### Scope of the module tables

- Every module table declares a `company_id` column in its own block (checked by a text scan, so it is a heuristic). All 115 are tenant-owned for now. None is global. Review each one before #251 uses this list.

### Shared concepts

- `users`: ambiguous (D1). Holds free-text `company`. Not reconciled with Central here, because the repo has no Central canonical-entity document.
- `companies`: root. Created with `IF NOT EXISTS` by 0014 and in `DRAFT_companies_foundation.sql`.
- `notifications`: ambiguous (`user_id` NULL means broadcast).
- `invoices`: tenant, from `user_id`. The other apps' invoice tables were not checked in this repo.
- Open: agreement with Central on these four entities is not recorded in the repo. Needs a Central sign-off before #251 starts.

### Decision log

- D6 (2026-11-18, default, for review): `company_id` is `uuid NOT NULL` on every tenant table. Keys and foreign keys are composite `(company_id, id)` where a parent exists. Global tables get no `company_id`. The `varchar` type in `DRAFT_approvals.sql` and `DRAFT_chatbot.sql` (B4) loses to `uuid`, because `withTenant()` uses `uuid`.
- D7 (2026-11-18, default, for review): the 115 module tables are tenant-owned, based on the `company_id` scan above. Their migration source is recorded as missing for 108 of them (see the gap above).
- Not decided: D1 (company id source), D2 (ambiguous tables), D3 (FK delete behaviour). These remain open.

## Runtime-created tables outside shared/schema.ts (issue #250, 2026-11-18)

The 138-row table above covers only `shared/schema.ts`. The tables below are created at boot or on demand by code that is not a Drizzle declaration, so the registry did not account for them. Each one is listed with its creator. None is classified yet: the class is a proposal for review under D6 and D7, and nothing here is agreed with Central.

Creators (exact `CREATE TABLE IF NOT EXISTS` statements found by search):

- `server/seed-all.ts`: `api_audit_logs`, `api_rate_limits`, `api_keys` (also in schema), `sip_trunks`, `sip_phone_numbers`, `sip_calls` (also in schema), `teams`, `team_roles`, `team_members`, `team_permissions`, `team_member_sessions`, `team_activity_logs`, `admin_teams`, `admin_team_roles`, `admin_team_members`, `admin_team_permissions`, `admin_team_sessions`, `admin_team_activity_logs`, `google_sheets_credentials` (also in schema).
- `server/routes/user-sip-gateways.routes.ts`: `user_sip_gateways`, `user_sip_phone_numbers`.
- `server/services/system-update-service.ts`: `system_updates`.
- `server/demo-mode/index.ts`: `demo_call_limit_logs`.
- `server/plugins/loader.ts` and `server/routes/plugin-installer.ts`: `plugin_migrations`.
- `server/integrations/voltagent/vector-pg/pg-vector-store.ts` creates a table named by a parameter, so its name is not fixed in code. It is not listed here.

Named in `drizzle.config.ts` as plugin-only (excluded from `drizzle-kit push`), with no creator found in this repo: `whatsapp_*`, `meta_whatsapp_*`, `whatsway_settings`, `messaging_logs`, `messaging_plugin_meta`, `user_email_templates`, `ve_*`. `ve_sessions` is created by `migrations/008_add_ve_session_id_and_voice_engine_tables.sql` and `migrations/009_fix_ve_session_id_and_all_missing_columns.sql`. The plugin packages that own the rest are not in this repo, so they cannot be classified here.

Proposed class for the tenant-looking runtime tables above (for review, not applied): `team_*`, `admin_team_*`, `teams` and `admin_teams` are staff or team membership tables, so they are ambiguous until D1 settles who owns a team. `user_sip_gateways`, `user_sip_phone_numbers` and `demo_call_limit_logs` are tenant (keyed by user). `system_updates` and `plugin_migrations` are global platform tables. `google_sheets_credentials` is already in schema and follows its existing row.

## Numbered SQL-owned Smart Task tables (#613)

These are deliberately outside the 138 shared Drizzle declarations above. `0058_smart_task_definitions` owns `smart_task_heads` and immutable `smart_task_definitions`; `0059_smart_task_run_claims` owns `smart_task_run_claims`. All three are company-scoped, FORCE RLS with `desk_app` and explicit column-level write grants. Checkpoints reference the canonical immutable company/task/version; no raw trigger facts or model output are stored. The registered migration pair is applied in that order; rollback takes exclusive locks and refuses to erase nonempty state. Disposable PostgreSQL acceptance: `tests/postgres/tenant-postgres-smart-task-candidates.test.mjs`. This inventory does not imply production deployment or scheduler activation.

`0060_smart_task_calendar_cursors` owns activation-bound calendar cursors with a composite definition-version FK, FORCE RLS and monotonic CAS watermark. It is SQL-owned, outside the shared 138-table Drizzle inventory. Recovery never advances past missing or uncertain execution evidence; rollback refuses nonempty cursors. The numbered file replaces the candidate, with no duplicate migration authority.

`0061_smart_task_effect_receipts` owns the immutable company/effect/day deduplication receipt and its composite staff-task reference. FORCE RLS protects receipts; the existing `staff_tasks` table retains transitional legacy DATABASE_URL role access (not FORCE) and a narrow restricted `desk_app` overdue-review projection. Migration and main application use the same DATABASE_URL role as 0031. A different prior legacy policy or unexpected broader restricted grants aborts registration; reconcile deployment roles explicitly, never widen grants to bypass the guard. Disposable non-superuser legacy-role and restricted-role regression: `tests/postgres/tenant-postgres-smart-task-effect.test.mjs`. No production execution implied.

`0062_workforce_staff_directory` adds no table. It adds `public.workforce_list_staff(uuid)`, a read-only SECURITY DEFINER lookup granted only to `desk_app` that returns the id and name of active owner, admin and member staff with canonical UUID ids for the pinned company (`app.company_id`), and refuses any other company with 42501. It serves the Agent Team read tool `users.list`, whose calls carry no human actor; `desk_app` still has no access to `users`. Rollback drops the function only. Disposable regression: `tests/postgres/tenant-postgres-workforce-staff-directory.test.mjs`. No production execution implied.

### Staff hours settings row generation (#630)

`0063_staff_hours_generation` adds an immutable opaque UUID to the existing staff hours row. It is SQL-owned and projected only by native settings queries; the booking availability schema and legacy internal read contract do not consume it. A fresh insert generates a new lifetime identity, updates retain it, and a repeated migration preserves it. Native HTTP updates and removals compare generation plus version inside the locked tenant transaction. No new table or authority; rollback requires reverting the corresponding HTTP/client changes first.

### Agent Team approval authority (#489)

`0067_team_approval_authority` adds `company_team_approval_limits` (one row per company, forced row-level security, `desk_app` SELECT only under `app.company_id`) and two SECURITY DEFINER functions granted only to `desk_app`. `team_approval_authority(company, actor, amount_cents)` returns `allowed` for the live owner, `allowed` for a live admin when the amount is known and at or below the company's owner-only amount (default 100000 cents, $1,000), `owner_required` above it or when the amount is unknown, and `forbidden` for anyone else; another company is refused with 42501. `set_team_owner_approval_limit(company, actor, cents, expected_revision)` lets only the live owner set the amount (0 to 100000000000 cents) with a revision check (40001 on a stale revision) and writes a `team.approval_limit.set` audit receipt in the same transaction. `desk_app` has no direct write grant. Rollback drops both functions and the table. Disposable regression: `tests/postgres/tenant-postgres-team-approval-authority.test.mjs`. No production execution implied.

`0070_smart_task_record_effects` extends the same SQL-owned Smart Task receipt boundary for immutable per-visit and per-job internal review effects. FORCE RLS, composite staff-task reference, exact effect types and live owner/admin role; no extra staff-task column grants. Reuses the existing 0061 policy names so ordered reapply stays compatible. Rollback refuses nonempty receipts. This is not external notification or invoice-send authority.

### Direct customer payment instructions (#1115)

`0078_service_payment_methods` owns three SQL-only company-scoped tables outside the shared 138 Drizzle declarations: immutable `service_payment_method_versions`, the current-version pointer `service_payment_method_current`, and immutable invoice-time `service_invoice_payment_instructions`. Tenant RLS applies to all three. Only the owner-only store function can add a setting version; it checks the current company membership, requires owner confirmation for enabled recipient details, and appends the existing company audit receipt in the same transaction. Issued invoices reference the exact enabled versions captured at issue, so later edits cannot redirect an existing invoice. The payment instructions are for manual customer handoff; no custody, settlement or transfer is performed. Rollback refuses to erase any current configuration, version or invoice snapshot.

### Customer invoice links (#1115)

`0092_service_invoice_share_links` owns one SQL-only company-scoped table, `service_invoice_share_links`, with tenant RLS for `desk_app`. Each row stores only the SHA-256 of a 256-bit link secret, the issuing owner or admin, an expiry (30 days, enforced by a check; owner decision 23 December 2026) and an optional one-time revocation; a trigger refuses any other update, delete or truncate. A partial unique index keeps one open link per invoice, and making a new link revokes the old one. The customer link carries its company id, so the public read runs inside `withTenant` for that company and RLS bounds it; no definer function or cross-tenant lookup exists. The public view returns only business name, invoice reference, status, totals, paid, balance, dates and the issue-time payment instructions. 0092 also adds `business.invoice.share` and `business.invoice.share_revoke` to the `business_append_audit` allowlist. Rollback refuses while any link row exists and restores the 0082 allowlist.

### Receipt reversals (#1115)

`0097_service_invoice_payment_reversals` owns one SQL-only company-scoped table, `service_invoice_payment_reversals`, with tenant RLS for `desk_app` (SELECT and INSERT only). One row cancels one whole recorded receipt: it names the receipt by company, invoice and id, must match its amount and currency, carries the owner's reason and is unique per receipt. A trigger refuses update, delete and truncate, so the receipt and its reversal both stay. The reversal trigger is the only writer that lowers `service_invoices.paid_cents`; the 0048 invoice guard is redefined so the balance must equal receipts minus reversals and a paid invoice may return to sent, partial or overdue only when its balance goes down. No refund, payout or other money movement happens. 0097 also adds `business.payment.reverse` to the `business_append_audit` allowlist. Rollback refuses while any reversal row exists and restores the 0048 guard and the 0092 allowlist.

### Staff attendance, site history, assets and fleet (#1164, #1163, #1153, #1154)

Promoted from `migrations/candidates` on the owner's request (20 Dec 2026); every route stays off until its env flag is set. `0080_staff_attendance` owns SQL-only `staff_attendance_sessions` and append-only `staff_attendance_events` (tenant RLS for `desk_app`, receipt-chain triggers, no delete). `0081_site_history` owns `property_site_observations` and `property_issue_events` and adds scope plus restrictive tenant-fence policies on `property_issues`, `property_site_observations`, `property_issue_events` and `visit_checklist_items`; rollback keeps those fences. `0082_business_assets_fleet` owns `business_assets` and the vehicle tables `business_vehicle_fuel`, `business_vehicle_service`, `business_vehicle_schedules` and `business_vehicle_renewals`, all with forced tenant RLS, and adds the four asset and fleet actions to `business_append_audit`. Each rollback refuses to drop non-empty evidence.

### Native approval tenant authority (0098)

`0098_approvals_tenant_authority` repairs the omission of existing `approvals` and `approval_rules` from the earlier tenant policy inventory. Both use FORCE RLS and exact company scope for `desk_app`; no unscoped or public policy is installed. Grants match the existing canonical service: SELECT/INSERT/UPDATE on approvals (no DELETE), SELECT/INSERT/UPDATE/DELETE on rules. Unexpected pre-existing policies or ownership by the restricted role refuse the migration for operator reconciliation. All existing records remain intact. Application rollback retains this security boundary; the down script refuses to remove it.

### API v1 customer creation receipts (#1407)

`0099_api_v1_customer_idempotency_receipts` owns the SQL-only `api_v1_customer_creation_receipts` table. A receipt records only the company, customer/property resource type, idempotency UUID, SHA-256 of normalized creation input and timestamp, not the raw customer payload. The composite primary key is tenant/resource-type scoped; customer and property primary keys remain globally unique within their own tables. FORCE RLS pins both SELECT and INSERT to `app.company_id` and public/default privileges are revoked. The restricted `desk_app` receives SELECT and INSERT only; inherited broad grants fail migration. Receipts and creations commit together; the receipt survives resource deletion, cascade and audit retention, and expires only with tenant deletion. The migration follows 0098 in the registered runner and journal. The down migration locks the table and refuses any existing receipt; disable the routes first, use an authorized migration operator that can verify all tenant rows, and retain nonempty receipts. Actual disposable PostgreSQL coverage: `tests/postgres/tenant-postgres-api-v1-customers.test.mjs`. No production activation implied.

### API v1 visit creation receipts (#1407/#1424)

`0100_api_v1_visit_creation_receipts` owns the SQL-only `api_v1_visit_creation_receipts` table. The key is company-scoped, the original actor/job/normalized interval are bound by SHA-256, and only the original generated visit UUID/creation timestamp and request digest are retained (no raw request body). FORCE RLS restricts SELECT/INSERT to the exact `app.company_id`; public/default and inherited broad privileges are refused. The table grants only SELECT and INSERT to restricted `desk_app`. A receipt and canonical creation/audit commit together; receipts intentionally have no job or visit foreign key so deletion/cascade cannot erase a tombstone. The company lifecycle alone may remove its receipts. Changed, edited, rescheduled or deleted visits cannot recreate via retry. Missing parent is hidden as 404. The registered runner and journal apply 0100 after 0099. Down takes an exclusive lock and refuses if any receipt exists, with routes disabled before an empty-only rollback. Disposable mounted coverage: `tests/postgres/tenant-postgres-api-v1-jobs.test.mjs`. Registration does not authorize production deployment or external API access.

### Native equipment custody and maintenance configuration (#1153/#1154)

`0101_asset_fleet_native_integration` owns SQL-only `business_asset_custody` with forced company RLS; composite company/asset/job/visit foreign keys, unique current custody per asset and unique return command, bounded history. Restricted `desk_app` gets SELECT, exact issue columns on INSERT and exact return columns on UPDATE, never table-wide write/delete. Effective inherited excess column INSERT/UPDATE/REFERENCES or any table/column grant option refuse migration. The existing 0082 schedule and renewal tables gain a version and last-command identity with exact configuration column grants only; current company, vehicle and revision remain canonical. The custody trigger atomically updates the existing asset state, and the asset guard refuses incompatible active custody. Existing assigned equipment without matching custody refuses migration rather than inventing possession. The four new audit commands are added to the canonical 0097 allowlist without removing existing actions. Down locks the affected tables and refuses any custody, schedule, renewal or associated audit evidence; empty-only rollback restores prior grants and audit authority. All new feature flags remain default-off. Registration does not imply production activation.
