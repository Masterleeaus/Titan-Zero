# Sorted → Supercharged MVP migration map

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

**Status:** Initial target-side reconnaissance; not a completion claim.  
**Historical author:** ChatGPT (initial target reconnaissance). This map does not assign work; use [START_HERE.md](../../START_HERE.md).

**Source repository:** [Masterleeaus/Sorted](https://github.com/Masterleeaus/Sorted)  
**Source commit inspected:** `dc9bade08c799813e3e2079323b07e7cdc7a01b8`  
**Source licence:** MIT, Copyright © 2026 Dovetails Services LLC. Preserve the copyright and licence notice in any copied/adapted substantial source.  
**Target issue:** [Supercharged #629](https://github.com/Masterleeaus/Titan-Zero/issues/629)

## Architecture rule

This is selective capability migration into the single Supercharged app. Do not merge Sorted's Next.js app shell, auth/session model, account database, worker deployment, payment stack or Central/Logto sign-in. Supercharged owns the canonical database, identity, company scope, permissions and migration chain. No dual writers or direct donor database access from production.

## First-pass source → target map

| Sorted source | Capability | Supercharged target observed | MVP disposition |
|---|---|---|---|
| `apps/web/app/api/v1/clients/route.ts` (source blob `c2daede7c8e2e26eb74d13415fe627da4d88d7b2`) | Company-scoped customer list/create; validation, normalisation and audit | `shared/schema.ts` already defines `clients` with `companyId`; no dedicated business-client API/storage route was found in the active Express route tree | **Adapt**: implement canonical company-scoped CRUD using Supercharged auth/tenant transaction, not Sorted's Next.js handlers or account session |
| `apps/web/app/api/v1/clients/[id]/route.ts` | Customer detail/update/delete | Same `clients` table; no dedicated route found | **Adapt** with company-scoped predicates, audit and negative tenant tests |
| Sorted migrations `001_core_schema.sql`, `006_client_address.sql`, `101_normalize_client_phones.sql`, `102_client_360_indexes.sql`, `142_client_square_customer_fields.sql` | Client/property/job/estimate/invoice source schema evolution | Supercharged already defines `clients`, `properties`, `work_orders`, `estimates` and related entities in `shared/schema.ts` | **Do not copy migrations**. Compare field semantics and add only missing MVP fields after #250–#254 ownership and migration review |
| Sorted property and client detail routes/components under `apps/web/app/api/v1/clients` and `apps/web/app/app/clients` | Customer/property records and customer view | `clients`, `properties`, `property_contacts` are already declared in Supercharged schema | **Adapt** minimum customer/property workflows; defer portal, SMS, import and advanced timeline features |
| `apps/web/app/api/v1/booking-requests/**` | Enquiry/intake, media, review and conversion | Supercharged has `quote_requests`, `appointments`, `visits`, `work_orders`; Scheduled migration is tracked separately in #630 | **Split**: enquiry/booking semantics only where required by MVP; scheduling authority and provider adapters belong to #630 |
| `apps/web/app/api/v1/estimates/**` | Quote/estimate lifecycle and line items | Supercharged defines `estimates` with company/client/property/work-order links; no dedicated business estimate routes were found in the active route tree | **Adapt** lifecycle and pricing rules in a Supercharged module after tenant/schema handoff |
| `apps/web/app/api/v1/jobs/**`, `apps/web/app/api/v1/work-orders/**` | Job/work-order execution, visits, completion | Supercharged defines `work_orders`, `visits`, `job_notes`, `job_signoffs`, `job_material_lines` | **Adapt** only basic create/assign/complete/evidence path; preserve one canonical job/work-order entity |
| `apps/web/app/api/v1/invoices/**` | Service invoice, line items, payments | Supercharged `invoices` table currently represents platform payment-transaction invoices (`transactionId`, `userId`, gateway snapshot); no distinct service-invoice table was found in the schema scan | **Do not reuse platform billing invoices**. Define one company-owned service invoice entity only after schema owner review |
| Sorted price-book/catalogue and estimator packages | Service catalogue, rate cards, materials/pricing rules | No canonical `services` table was found in the current `shared/schema.ts` table-name scan; estimates and property/work-order records exist | **MVP decision needed**: introduce the smallest service/rate-card entity required for quoting, not the full materials/estimator engine |

## Important target-side findings

- Titan Zero is not starting from an empty business schema. The active `shared/schema.ts` already declares company-scoped `clients`, `properties`, `property_contacts`, `work_orders`, `visits`, `estimates`, `quote_requests`, `service_agreements` and `maintenance_plans`.
- Those declarations are not proof that the tables exist in a deployed database. The active numbered SQL migration chain inspected does **not** create `companies`, `clients`, `properties`, `work_orders`, `visits` or `estimates`; migration 0017 explicitly records that no `companies` table existed at that point. The current 0031 tenant-RLS table registry also omits these business-domain tables. They are presently schema declarations without a complete active migration/RLS path.
- The active Express route tree has no dedicated business CRUD route for clients, properties, estimates or work orders. Existing `/api/crm` is lead management; `/api/contacts` is communications/campaign contacts.
- The existing `invoices` table is platform subscription/payment billing, not a service-business invoice. Keep those domains separate.
- `server/infrastructure/database/tenant-context.ts` and `tenant-transaction.ts` provide tenant primitives, but #250–#254 still govern the canonical schema registry, migration/RLS rollout and route enforcement. The business tables must be created, granted and protected by RLS in an ordered migration before routes are exposed.
- Existing `server/modules/chatbot/customers/*` is a separate chatbot-customer model and is not the canonical service-business `clients` entity.

## Sequenced implementation plan

1. **Schema foundation (original plan):** The business schema/migration stream was separate from auth runtime. Add the missing canonical `companies` table and company-owned MVP tables in the ordered SQL chain, reconcile `user_company_memberships`, create tenant-safe composite foreign keys, grants and RLS policies, and provide reversible down migrations. Review the migration and transaction helper independently.
2. **Customer/property vertical slice:** implement Supercharged-native list/create/read/update for `clients` and the minimum `properties` relationship, with server-derived company ID, company-filtered reads/writes, audit events, validation and two-company PostgreSQL tests.
3. **Service catalogue decision:** add only the minimum company/global service and rate-card model required for estimates, with migration registry and ownership review.
4. **Quote slice:** adapt the smallest useful Sorted estimate workflow to existing `estimates` and line-item structures; preserve review/approval and idempotent transitions.
5. **Job slice:** connect approved quote → `work_orders`, basic assignment, completion and evidence using existing canonical records.
6. **Invoice/payment slice:** add a distinct business invoice/payment model; never reuse platform billing `invoices`.
7. Link every retained/deferred/rejected capability and source path to #629; move non-MVP requirements to #637.

## Explicit exclusions for MVP

- Bulk client import (Sorted #146): no matching target route; target already has a 1 MB default JSON request limit. Reassess only if bulk import is explicitly admitted to MVP.
- Sorted #125 incomplete runtime inventory: source evidence only, not a reason to port its unfinished runtime.
- Client portal, SMS, Square integration, broad price-book/materials catalogue, recurring maintenance, advanced reporting, broad integrations and workforce features unless #629 acceptance explicitly requires them.
- No donor auth, account/company tenancy, central sign-in, app shell, standalone deployment or database migration history.

## Verification still required

- Claude account 2 completes the full source-to-target inventory with exact source paths/commit and licence provenance.
- Claude account 1 confirms schema, tenant and migration boundaries.
- ChatGPT implements each target slice in a dedicated PR, runs focused tests plus relevant PostgreSQL two-company tests, and obtains independent review before merge.

## Customer/property integration — 14 December 2026

- #635 and #638 are merged; native auth is retained.
- #650 supplies the 0044 client/property migration, tenant composite foreign keys and RLS; PostgreSQL and CI verification remain required.
- #643 was superseded by #652, the tenant-scoped API candidate. #660 adds the catalogue and #663 quote/job persistence; neither is deployed.
- Reserve 0045 for #649 booking, 0046 for #660 and 0047 for #663. Reconcile the registry on the final chain before merging dependent PRs.

- #652 now verifies current active account and company membership for all nine endpoints and uses manager-only deletion. Its six mutation operations append a canonical audit receipt within the same pinned tenant transaction. Verify migrated audit_logs.company_id and RLS/grants, actual HTTP and PostgreSQL acceptance, and concurrent revocation behavior before release.

Keep #629 open until the actual workflow acceptance is verified.
