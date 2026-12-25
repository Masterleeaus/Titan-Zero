# MVP schema registry — canonical active domains

Refs #250, #251, #252, #253, #254, #629, #630, #477. Source baseline for this update: [ed0ce8b](https://github.com/Masterleeaus/Supercharged/tree/ed0ce8b0377d4bf3363c9aa401311bf71fe8e360). This is a source reconciliation, not a live database audit or a declaration of release acceptance. The [MVP scope](MVP_SCOPE.md) takes precedence over the historical [tenancy inventory](TENANCY-INVENTORY.md); the [safe migration runner](../scripts/run-safe-migration.mjs) is the ordered source of migration authority. No Central/Logto approval or schema authority is required. Do not alter historical migration files to correct this inventory.

## Classification and ownership

- **T**: tenant-owned, with an explicit company identity. Access must be scoped to the authenticated company; composite foreign keys protect related tenant records where specified.
- **A**: account-owned authentication record, deliberately not a company-owned business record. The native auth boundary must verify the account and its current membership before tenant access.
- **G**: global technical ledger/registry with an explicitly limited owner. Never expose through a generic tenant CRUD interface.
- **R**: retired or deferred/reference data; not a second canonical writer. Existing schema does not imply a feature is enabled.
- RLS statements below describe the reviewed SQL, not a claim that all runtime roles are restricted or every route uses withTenant(). The 0031 migration can skip absent tables and preserves an application-role access policy; its presence is not sufficient proof of isolation.

## Identity, membership and audit

| Table | Class / owner | Ordered source and key / access notes |
| --- | --- | --- |
| users | A / native auth #471 | Existing base account table; varchar account ID referenced by 0017 and 0042; legacy company_id is a backfill input, not membership authority. 0071 revokes PUBLIC/desk_app access to `password` and fails if effective desk_app access remains; 0074 later grants the separate NOLOGIN `auth_login` role SELECT on (id,email,password) and UPDATE on (password,updated_at). Effective catalog/connection verification remains #254 work. |
| companies | T registry / #471, #250 | 0014 and 0041a; UUID id is the tenant key itself, not an additional company_id. Restricted role SELECT policy matches id to app.company_id. |
| user_company_memberships | T relationship / #471 | 0017, 0040, 0041, 0041a; PK (user_id, company_id), company index, user FK and company FK; role is non-null. Membership resolution precedes tenant context; don't grant generic user-directory access. |
| company_invitations | T / #471 | 0041, 0041a; company index, one open invitation per email constraint, user and company FKs, restricted tenant policy. 0071 revokes all table and column privileges from PUBLIC/desk_app and fails closed if effective desk_app access remains; 0071 rollback does not restore invitation privileges. |
| company_role_changes | T / #471 | 0041, 0041a; company/time index, company FK, restricted SELECT/INSERT, no UPDATE/DELETE/TRUNCATE for desk_app. |
| user_two_step; user_two_step_backup_codes; two_step_challenges | A / #471 | 0042; account FK; unique account/code hash or token hash, challenge expiration index. 0071 revokes all table and column privileges from PUBLIC/desk_app and checks for remaining effective desk_app access. Not tenant CRUD; 0074 does not grant auth_login access to these tables. |
| otp_verifications; refresh_tokens | A / native auth #471 | Base records in 0000; 0031/0055 add tenant-era policy/company metadata. 0071 revokes all table and column privileges from PUBLIC/desk_app and fails if effective desk_app access remains. 0074 grants table CRUD to separate NOLOGIN `auth_login` and company-scoped RLS policies; its provisioned LOGIN member must use the separate auth connection and must not be linked to desk_app. |
| audit_logs | T receipts with legacy unscoped rows / #251, #629 | 0031, 0044a, 0050; company index and scoped read/insert policies; 0050 business actor and append functions. 0044a allows nullable legacy company_id and retains earlier policies: do not claim globally append-only or universally NOT NULL. |

## Business management — one canonical writer (#629)

| Table | Class | Ordered source and key / access notes |
| --- | --- | --- |
| clients | T | 0014, 0044; company FK, (company_id,id) unique, company index, non-null company/name, tenant policy. |
| properties | T | 0014, 0044, 0047; same-company client FK, company index and composite unique keys, non-null company/client/address, tenant policy. |
| property_contacts | T, deferred unless active route established | 0014; company/property/client FKs and company index. Do not infer mounted contact CRUD or effective RLS from declaration. |
| business_services | T | 0046; canonical quote and booking catalogue, company FK, composite unique company/id, tenant policy. |
| estimates | T | 0014, 0047, 0051, 0054, 0072; same-company customer/property/job/service/booking/visit FKs, scoped creation key, price snapshot and tenant policy. 0072 adds `supersedes_quote_id` with same-company predecessor FK, unique (company_id,booking_id,booking_version), at most one linked job per booking, and one successor per predecessor. Its trigger validates the confirmed booking snapshot and customer/property link, requires the latest quote as predecessor for a reissue, and makes that predecessor immutable. There is no separate quote-history table: the successor pointer is stored on the canonical estimate. The down migration refuses rollback if successor links or multiple quotes for one booking exist. |
| work_orders | T | 0014, 0047, 0049; company/customer/property FKs, composite company/client/id, tenant policy and guarded completion. |
| visits | T | 0014, 0049; same-company job FK, company/job index, positive interval, tenant policy, staff membership and status/evidence trigger. |
| visit_checklist_items; job_signoffs | T | 0014, 0049; company/visit linkage, restricted read access used by completion guard; not evidence of a mounted editing feature. |
| service_invoices | T | 0048; company/customer/quote/job FKs with tenant-safe parent keys, tenant policy; distinct from platform subscription invoices. |
| service_invoice_payments | T | 0048; same-company invoice FK, tenant policy; receipt ledger, not an external payment processor. |

Staff identity is the native user plus current company membership. 0049 and 0050 expose narrow membership/role/staff functions instead of granting the business role unrestricted users-table access. Quote and job identity remain distinct; booking conversion preserves the immutable service and price snapshot. No new Sorted tables or duplicate domain writers.

## Smart Task effects — #613, #722

| Table | Class / owner | Ordered source and key / access notes |
| --- | --- | --- |
| staff_tasks | T | 0014, 0061, 0070, 0075; company/id unique key, same-company work-order and visit FKs, company index. 0061 enables RLS and retains a migration-role legacy policy; desk_app receives narrow column grants and company-scoped policies for the permitted task kinds/titles. RLS is not forced on this table. |
| smart_task_effect_receipts | T / #613 | 0061, 0075; daily idempotency key PK (company_id,effect,review_day), unique (company_id,staff_task_id), same-company task FK and actor-user FK. RLS enabled and forced; desk_app SELECT plus narrow INSERT, constrained to current company and owner/admin actor. 0075 adds `quote_follow_up_review` to the allowed effects. |
| smart_task_record_effect_receipts | T / #722 | 0070; migration-only table (not a second Drizzle writer). PK (company_id,effect,record_id), unique (company_id,staff_task_id), same-company task FK, actor-user FK, 64-character lowercase hex run key; effects are completed-visit and completed-job review. RLS enabled and forced; desk_app SELECT plus narrow INSERT for current company, owner/admin actor and matching completed source record. 0070 widens allowed staff-task titles. Its down migration refuses to drop nonempty receipts and restores the earlier overdue-only task policy. |

The 0070–0072 entries are journal indices 70–72 (`0070_smart_task_record_effects`, `0071_restrict_business_credentials`, `0072_booking_quote_reissue`). For 0071, the down migration is explicitly operator-reviewed: it restores only SELECT/INSERT/UPDATE/DELETE on `otp_verifications` and `refresh_tokens` to desk_app; it does not restore invitation/two-step/password grants. These source-level statements do not prove the live role graph, applied migration state or runtime connection selection; #251/#252/#254 remain responsible for migration, enforcement and integrated evidence.

## Scheduling and booking — #630

| Table | Class | Ordered source and key / access notes |
| --- | --- | --- |
| chatbot_booking_calendars | T | 0052; composite company/id and company/number uniqueness, restricted tenant policy. |
| chatbot_appointments | T | 0052, 0053; same-company calendar/conversation/service FKs, confirmed-start uniqueness, company/calendar/time and staff/time indexes, version and service snapshot checks, tenant policy. Canonical booking authority. |
| chatbot_booking_reminders | T | 0052; composite appointment FK and due index, tenant policy. Confirm worker path separately. |
| chatbot_booking_settings | T | 0052; unique company, tenant policy. |
| chatbot_booking_requests | T | 0052; same-company appointment FK, retry ledger and tenant policy. |
| chatbot_booking_holds | T | 0052; same-company calendar FK, user FK, company/id uniqueness and live-hold index; tenant policy. |
| chatbot_booking_customer_links | T | 0054; same-company booking/customer/property FKs, verifier user FK; forced RLS, restricted read and insert. No automatic email/name identity binding. |
| chatbots; chatbot_conversations; chatbot_messages | T supporting legacy domain | 0010c; same-company chatbot and conversation linkage. Conversation FK is optional on appointments. Broad chatbot authoring and messaging are Post-MVP; verify effective route access rather than promoting them by association. |

The booking authority is not the legacy generic appointments table or the old Scheduled mirror. Treat those as R unless their current consumer is explicitly inventoried and mapped to canonical booking before retirement. A staff user FK alone is not proof of current same-company membership; the API and transaction checks must establish this.

## Front Desk and retired identity — #477, #632

| Table | Class | Ordered source and key / access notes |
| --- | --- | --- |
| tzfd_site_connections | T | 0030; UUID id, company_id NOT NULL, company/status index, one active site and unique pairing code hash; restricted tenant policy for admin routes, owning role used to resolve pre-tenant pairing/signature identity. 0073 adds default-deny paid Assistant/Team grants (exact legacy field names; target plan/pack mapping #707/#1014 requires verification) tied to paired_at and last grant actor/time; same row and tenant boundary. Historical migration has no company FK. |
| tzfd_request_nonces | G / signed site replay ledger | 0030; PK (site_id,nonce), expiration index, PUBLIC access revoked; no company_id because pre-tenant site lookup precedes verified tenant resolution. |
| tzfd_company_plans | T / Front Desk entitlement | 0038; company_id PK, RLS enabled, PUBLIC access revoked. Historical migration has no company FK. |
| central_signin_archive; central_signin_archive_runs | R / authorized archive and reconciliation only | 0039; archive source/time index, RLS enabled; retention and retrieval controls are separate operator obligations. No runtime identity authority. |

Standalone WordPress booking remains locally owned when disconnected. Connected booking must use the canonical Titan Zero appointment authority; site pairing/hosted AI support does not prove the connected booking handoff works. The 0030/0038 missing company FK, owner-role exceptions, and verified current-company binding need explicit disposition before release; never assume every historical row belongs to a valid company.

## Migration order and verification gaps

The active business migration subsequence is 0044 → 0044a → 0046 → 0047 → 0048 → 0049 → 0050 → 0051 → 0052 → 0053 → 0054. The omitted 0045 is not a registered migration. Preserve published filenames, journal indices and runner order; use forward migrations for corrections. 0014 is an earlier creation source for companies and field-work records even though later migrations create/reconcile and constrain them again. The earlier historical statement that 0014 did not create those tables is stale. The 0070–0072 journal entries described above are later, separate schema/security/booking changes; they do not make the intervening registered migration sequence optional.

Remaining #250/#251–#254 work:

- Reconcile base users, registration/recovery, refresh/session and verification records, the actual platform entitlement path, and any active service identity records with their source migrations and ownership.
- Inventory actual mounted routes, workers and WebSocket paths for the above records; prove all tenant-bound access uses a verified company and restricted transaction. Explicitly classify any remaining active plugin tables, legacy mirror consumers and raw SQL.
- Compare actual disposable PostgreSQL catalog (including grants, constraints, indexes, RLS/FORCE and ownership) against this registry after fresh, upgrade, rollback and re-apply. Preserve intentional account/global exceptions. Do not infer effective privileges from SQL text alone.
- Review unresolved historical null scopes, Front Desk company FK gaps, and optional conversation/legacy dependencies. Any correction is a separate scoped implementation with data reconciliation and rollback.
- Link complete two-company/negative tests and current-head CI, Front Desk disconnected/connected staging, and actual donor data reconciliation. Existing historical inventory remains reference for dormant tables; no dormant table is promoted solely because it appears in the schema.

This file does not close #250 or certify production readiness. It records the reviewed source slice and the outstanding acceptance work rather than reopening deferred module parity.

## Current registered source sequence (0086–0103)

The current active journal contains 100 entries (indices 0–99); the unattended runner includes 96 in matching relative order. Its intentional exclusions are base 0000 and historical operator-only migrations 0018, 0019 and 0029. The registered suffix is 0086 booking calendar settings, 0087 autonomy output evidence, 0088 booking series, 0089 signed booking-site grants, 0090 workforce morning brief, 0091 plugin checkout intents, 0092 invoice share links, 0094 Academy published curriculum, 0096 autonomy team grants, 0097 service invoice receipt reversals, 0098 approvals tenant authority, 0099 API v1 customer idempotency receipts, 0100 API v1 visit creation receipts, 0102 booking-linked assigned-visit overlap guard, and 0103 booking-linked unstarted visit cancellation authority. 0093/0095 are not registered; 0101 remains unregistered. Optional candidates remain out of the active registry pending separate review. The additive 0102 guard changes no table: a confirmed booking time move that synchronizes a separately assigned visit must satisfy the same tenant/staff overlap authority as canonical visit assignment; contention or uncertain isolation refuses rather than committing conflicting schedules. 0103 requires canonical Bookings cancellation for an unstarted, synchronized linked visit while its appointment is confirmed; the nested canonical sync sees the cancelled appointment and can proceed. Existing after-start review paths and historical stranded records are not silently changed. Existing historical sync functions and optional 0101 candidates are not changed.

Academy 0094 establishes a global published package/revision/placement registry and tenant-specific enrolment, progress and assessment records. Raw publication access is restricted and tenant records use RLS with narrow approved assignment/read boundaries; do not infer effective grants from source text alone or use content import as competency or scoring authority. Publication needs a trusted manifest digest, as described in [Current deployment procedure](DEPLOY_PROCEDURE.md#academy-private-publication-migration-0094).

This records source and journal parity only. It does not establish the deployed database catalog, final legacy startup DDL retirement, policy verification or production backup/restore acceptance.
