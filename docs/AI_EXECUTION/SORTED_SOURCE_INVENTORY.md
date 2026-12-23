# Sorted source inventory for the Supercharged MVP

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

**Status:** Source-side inventory for review. Not a completion claim and not an implementation.

> This document records the donor inspection and target gaps at that snapshot. For current implementation and release status, see [#629](https://github.com/Masterleeaus/Titan-Zero/issues/629). Supercharged now has its own service invoices and payment-status ledger.

**Author:** Claude account 2 (donor-source analyst). Target implementation, schema and migrations stay with ChatGPT.
**Companion to:** `docs/AI_EXECUTION/SORTED_MIGRATION_MAP.md` (ChatGPT, PR #639). This file adds the exact source paths, provenance and rules that the map's "Verification still required" section asks Claude 2 for. It does not change the map.
**Source repository:** [Masterleeaus/Sorted](https://github.com/Masterleeaus/Sorted)
**Source commit inspected:** `dc9bade08c799813e3e2079323b07e7cdc7a01b8` (same as PR #639)
**Target issue:** [Supercharged #629](https://github.com/Masterleeaus/Titan-Zero/issues/629)

## Provenance and licence

| Source area | Origin | Licence position | Rule |
|---|---|---|---|
| Whole repo (`apps/web`, `packages/*`, `services/worker`, `db/*`) | Imported from the upstream `ai-fsm` app (first commit `685401b`, "Initial import of ai-fsm app", 8 Nov 2026; README names upstream `byesaw13/ai-fsm`, product "Dovetails FSM"). Later commits by Titan and Claude. | MIT, "Copyright (c) 2026 Dovetails Services LLC" | **Adapt semantics.** Any substantial copied text must keep the Dovetails MIT notice. Prefer rewriting from the rules below. |
| `titan-donor/**` (workforce, incompatible-zero-runtime, postgres-zero-patch-backup) | Titan files dropped into the ai-fsm tree | Mixed; not Sorted's own code | **Reject.** Supercharged already has its own workforce runtime. |
| `packages/central-client`, `packages/titan-platform` | Titan Central integration | — | **Reject.** Central sign-in is removed (#471). |
| `db/migrations/**` (224 files) | Upstream plus Titan | MIT | **Do not copy** (agrees with PR #639). Use as a rules reference only. |

US-centric defaults to replace: `packages/money` formats USD; payment methods include Venmo, Zelle and Square; tax is a single per-invoice percentage. Supercharged's first users are in Australia, so currency, GST and payment methods need a target decision.

## MVP inventory

| MVP step | Sorted source paths | Rules worth keeping | Target (from PR #639) | Disposition |
|---|---|---|---|---|
| Customers | `apps/web/app/api/v1/clients/route.ts`, `clients/[id]/route.ts`, `clients/__tests__/` | Company-scoped list/create/update; validation and phone normalisation | `clients` | **Adapt.** Skip `clients/import` (bulk import, #146). |
| Properties | `apps/web/app/api/v1/properties/route.ts`, `properties/[id]`, `properties/__tests__/` | Property belongs to one client in one company | `properties`, `property_contacts` | **Adapt** minimum. Defer property timeline views (migrations 057, 065, 103). |
| Enquiry intake | `apps/web/app/api/v1/booking-requests/**`; statuses in `packages/domain/src/statuses.ts` (`bookingRequestStatusSchema`) | Funnel `pending → assessment_booked → estimated → converted`; side lanes `needs_info`, `reviewed`, `duplicate`; loss `lost`; spam `cancelled`. Staff may set only the side lanes; the system advances the funnel. | `quote_requests` | **Adapt** the status rules. Scheduling belongs to #630 (see `SCHEDULED_MIGRATION_MAP.md`). |
| Quotes | `apps/web/app/api/v1/estimates/route.ts`, `estimates/[id]/{transition,send,respond,review,convert,create-job}`, `packages/domain/src/estimate-schemas.ts`; immutability trigger in `db/migrations/004_workflow_invariants.sql` | Transitions `draft → sent → approved / declined / expired`; approved, declined and expired are terminal. A sent estimate's prices cannot change (DB trigger). Line types `labor`, `materials`, `handling_fee`, `adjustment`. | `estimates` (same five statuses already) | **Adapt** transitions and immutability. **Defer** `estimate-engine/**` (painting and construction pricing), `ai-*` routes, `decompose`, multi-option presentation, PDF. |
| Quote → job | `estimates/[id]/create-job/route.ts` (returns 201 created or 200 existing) | Only approved estimates; repeat call returns the existing job | `work_orders` | **Adapt.** Keep the "repeat returns existing" behaviour as the idempotency rule. |
| Jobs | `apps/web/app/api/v1/jobs/**`, `work-orders/**`; `packages/domain/src/{statuses,work-order,work-order-lifecycle,stages}.ts`; job transition trigger in migration 004 | Sorted keeps **two** records (job and work order). Job: `draft → quoted/scheduled → in_progress → completed → invoiced`, cancel from scheduled or in progress. Work order status is derived from its visits (`deriveWorkOrderStatus`), with manual holds kept unless completion criteria are met. | One `work_orders` table, statuses `draft, scheduled, in_progress, completed, cancelled` | **Adapt into one entity.** Map Sorted job + work order onto `work_orders`. Drop `quoted` and `invoiced` as job statuses; quote and invoice state live on their own records. |
| Staff and assignment | `apps/web/app/api/v1/users/**`; `roleSchema` (`owner`, `admin`, `tech`) | Only an owner may create non-tech users | `user_company_memberships`, `visits.assigned_user_id` | **Adapt** the role rule onto Supercharged memberships. Defer teams, time clock, vehicles, mileage, payroll. |
| Visits and completion | `jobs/[id]/visits`, `work-orders/[id]/{start-visit,complete,completion-criteria}`; `packages/domain/src/{visits,visit-closeout,completion-criteria}.ts`; visit transition trigger in migration 004 | Visit `scheduled → dispatched → traveling → arrived → in_progress ⇄ waiting → completed`; cancel from any open state. Completion needs its criteria met; returning with no next visit planted must not auto-complete. | `visits` (`scheduled, arrived, in_progress, completed, cancelled`), `job_signoffs`, `job_notes` | **Adapt** with the target's smaller status set. Defer dispatched, traveling and waiting. |
| Invoices | `apps/web/app/api/v1/invoices/route.ts`, `invoices/[id]/{transition,line-items,send}`, `estimates/[id]/convert`; immutability trigger in migration 004 | Transitions `draft → sent → partial/paid/overdue`, `void` from any unpaid state; `paid` and `void` terminal. Once sent, only `paid_cents` and status may change. Only an approved estimate converts to an invoice, and only one final invoice per estimate. Tax = round(subtotal × rate / 100). | No service invoice table yet (PR #639: do not reuse platform `invoices`) | **Adapt** after the target adds a service invoice entity. Defer deposit and progress invoices, labour-from-time, expenses, travel, PDF. |
| Payment status | `invoices/[id]/payments/route.ts`, `payments/[id]`; trigger in migration 004 section 5 | Lock the invoice row (`FOR UPDATE`); refuse payment on a non-payable status; amount checked against total − paid − deposit; inserting a payment updates `paid_cents` and moves status to `partial` or `paid`. | — | **Adapt** the rules. **Do not copy** the idempotency method: Sorted stores the key as a `[idem:…]` prefix in `notes` and matches with `LIKE`. Use a real unique column. Defer Square links and card processing. |

## Everything else in Sorted

**Defer to after release (#637):** automations, AI estimate and interview routes, portal, push, SMS, Square, price-book and materials catalogue, purchase orders, expenses, mileage and vehicles, time clock and payroll, reports, day review, change orders, scope templates, captures, vault items, travel, quick-book.

**Reject:** `titan-donor/**`, `packages/central-client`, `packages/titan-platform`, Sorted's Next.js app shell, auth/session, account-as-tenant model (`session.accountId` used as `company_id`), worker deployment, migration history.

## Donor assumptions to remove

- `session.accountId` is used as the company id. Supercharged derives the company from its own auth and `withTenant`.
- Business rules live in Postgres triggers (migration 004). Supercharged can keep them as triggers or move them into the service layer, but each needs a two-company Postgres test.
- USD formatting, US payment methods and a single tax rate.

## Acceptance scenarios (for ChatGPT's PRs)

1. A sent quote's line items and totals cannot be changed.
2. Only an approved quote creates a job; a second call returns the same job.
3. Only an approved quote converts to an invoice; only one final invoice per quote.
4. Job transitions outside the allowed set are refused.
5. A job is not marked complete while its completion criteria are unmet.
6. Once an invoice is sent, only payment fields change.
7. A payment over the remaining balance is refused; a part payment sets `partial`; the last payment sets `paid`.
8. Two payments with the same idempotency key record one payment.
9. Payment on a `draft`, `paid` or `void` invoice is refused.
10. Company A cannot read or change company B's customers, quotes, jobs, invoices or payments.

## Not read in this pass

- `db/migrations/**` beyond 001 and 004.
- `services/worker/**` (no MVP need found).
- Route test folders, beyond noting they exist; they are a source of more scenarios.
