# Scheduled → Supercharged MVP migration map

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

**Status:** Source-side analysis for review. Not a completion claim and not an implementation.

> This document records the donor inspection and target gaps at that snapshot. For current implementation and release status, see [#630](https://github.com/Masterleeaus/Titan-Zero/issues/630). The canonical company service catalogue now exists in Supercharged; do not create another one.

**Author:** Claude account 2 (donor-source analyst). Target implementation, schema and migrations stay with ChatGPT.
**Source repository:** [Masterleeaus/Scheduled](https://github.com/Masterleeaus/Scheduled)
**Source commit inspected:** `d0e153997737fe205b05c8d72e420ab98cf59fe3` (14 Dec 2026)
**Target issue:** [Supercharged #630](https://github.com/Masterleeaus/Titan-Zero/issues/630)
**Related:** Sorted map (#629, PR #639) owns enquiry, quote and job semantics. This map owns scheduling authority.

## Architecture rule

Selective capability migration into the single Supercharged app. Take booking **behaviour** and its tests as specifications. Do not take Scheduled's Laravel app, PlusAgency site builder, Central/OIDC identity, signed sidecar transport or MySQL locks. Supercharged's own auth, `withTenant` transaction, RLS policies and migration chain stay canonical.

## Provenance and licence

| Source area | Who wrote it | Licence position | Rule |
|---|---|---|---|
| `private/cleanto/**` (Cleanto 8.5) | Upstream commercial script | Not covered by the repo's MIT licence | **Reject.** Copy no code, SQL or text. Behaviour only, and only where the same behaviour is also in Titan-written code below. |
| `core/**` except Titan-written `app/Booking/**` | PlusAgency site-builder base | Third-party base | **Reject.** Out of MVP scope. |
| `core/app/Booking/**`, `core/database/migrations/2026_*` | Titan | MIT, "Copyright (c) 2026 Titan Zero" | **Adapt semantics.** Keep the MIT notice if any substantial text is copied. |
| `private/booking-sidecar/**` (`Titan\BookingSidecar`, ~260 files) | Titan | MIT | **Adapt semantics only.** Its own README calls it a historical prototype (only services/health live; create/slots/cancel/payment fail closed). |
| `scheduled/src/**` (link-assertion, nonce-store, kid-guard) | Titan | MIT | **Reject.** Central linking code. |

## Which donor engine to follow

Scheduled holds two booking engines. Use the newer one as the primary reference.

1. **Native engine (primary):** `core/app/Booking/Native/NativeBookingEngine.php`, `SlotPlanner.php`, migration `core/database/migrations/2026_12_13_000004_create_native_booking_tables.php`. PostgreSQL, RLS keyed on a transaction setting, `(company_id, id)` composite foreign keys, holds, idempotency keys, optimistic `version`. This is already shaped like Supercharged.
2. **Sidecar (secondary):** `private/booking-sidecar/src/**`. Older and wider. Useful for the parts the native engine lacks: reschedule, DST wall-clock rules, cancel roles, server-side quote arithmetic.

## Source → target map (MVP booking path)

| Capability | Donor source | Supercharged today | Disposition |
|---|---|---|---|
| Service catalogue for booking (duration, slot interval, buffers, min notice, capacity, price in cents, currency) | Native `booking_services` table and its CHECK constraints | No canonical `services` table (Sorted map notes the same gap). `appointment_settings` is user-scoped. | **Adapt.** One company-owned service entity shared with quoting. Decision for ChatGPT with #629 so there is one services table, not two. |
| Staff who can do a service | Native `booking_staff`, `booking_staff_services` | `visits.assigned_user_id`; workforce users exist | **Adapt.** Map booking staff to Supercharged users. Do not add a second staff table. Drop `central_user_id`. |
| Weekly hours and time off | Native `booking_weekly_hours` (ISO weekday, opens/closes, per location), `booking_time_off`; sidecar `StaffShiftWindow`, `BreakWindow`, `DayOffPolicy`, `TimeOffWindow` | `appointment_settings.working_hours` JSON (user-scoped); chatbot calendars use the same weekly JSON | **Adapt.** Per-staff hours plus time off. A day-off row fails closed. Overnight shifts rejected for MVP. |
| Availability / slot grid | Native `availability()` + `SlotPlanner::slots()`; sidecar `AvailabilityEngine`, `SlotGrid` | `server/modules/chatbot/bookings/availability.ts` (grid anchored to working-hours start, no past slots) | **Adapt.** Extend the existing module: per-staff, minus bookings, live holds and time off; respect min notice; buffers block time; step 5–120 min; cap 500 slots per query. |
| Hold a slot during checkout | Native `hold()` and `booking_holds` (TTL 60–1800 s, released on commit, live holds block slots) | None | **Adapt for MVP** if Front Desk connected mode needs it; otherwise **defer**. Decision for ChatGPT. |
| Create / confirm booking | Native `commit()`; sidecar `BookingCommand`, `BookingAtomicPersist` | `booking-service.ts` create with overlap guard (DECISIONS D8, D9) | **Adapt.** Gaps listed below. |
| Idempotent create | Native: `idempotency_key` unique per company, `request_hash` sha256, replay returns the stored booking, mismatch → `idempotency_conflict`. Sidecar: ledger `titan_booking_requests` (pending/completed), never repriced on replay | No idempotency key on create | **Adapt.** Required by MVP release gate ("idempotent"). |
| Concurrency | Native: `pg_advisory_xact_lock(hashtextextended('…:staff:'+id))`, then re-check under the lock. Sidecar: sorted per-staff and per-booking locks, single 5 s budget | Storage checks and writes in one step; `blocked_range` exclusion constraint is still a draft (D16, unverified on Postgres) | **Adapt.** Transaction advisory lock per staff, or the `tstzrange` exclusion constraint. Either needs a real Postgres test. |
| Reschedule | Sidecar `BookingReschedule*` (19 files). Native engine has none. | None (D7) | **Adapt from sidecar.** Rules below. MVP requires reschedule. |
| Cancel | Native `cancel()` with expected `version`; sidecar `BookingCancellationPolicy`, `BookingCancellationGuard` | confirmed → cancelled | **Adapt.** Add version check and who cancelled (customer vs owner). |
| State machine | Native: `confirmed`, `cancelled`. Sidecar: A→[C,R,CC,CS,MN]; C→[RS,CC,CS,CO,MN]; RS→[C,CC,CS]; terminal R, CC, CS, CO, MN | confirmed, waitlisted, cancelled (D5, D6) | **Adapt a small set:** `confirmed`, `rescheduled` (or keep confirmed + version), `cancelled_by_customer`, `cancelled_by_owner`, `completed`, `no_show`. Waitlist stays as built. |
| Time zones | Native `SlotPlanner::zone()` (IANA list only); sidecar `BookingTimeZonePolicy`, `BookingLocalTimeResolution`, `BookingWallClockDuration` | `isValidTimezone` local copy | **Adapt.** IANA only, no offset aliases. Refuse a start that does not exist or is ambiguous on a DST change. Durations are elapsed minutes. |
| Server-side price | Native: price from service row in cents. Sidecar `BookingPriceAuthority`, `BookingQuote::total` (no negatives, discount ≤ subtotal, overflow guard) | Not in booking module | **Adapt.** Never trust a client total. Hand the price to the quote (#629). |
| Booking → quote / job handoff | None in donor (Scheduled stops at the booking) | `quote_requests`, `estimates`, `work_orders`, `visits` | **New in target.** A confirmed booking becomes a `visits` row under a `work_orders` row once the quote is approved. Owned by ChatGPT with #629. |
| Tenant scope | `CanonicalCompanyTransaction` sets `titan.company_id`; every query also names `company_id`; composite FKs | `withTenant` + `desk_app` RLS policies | **Already covered by target.** Copy the composite `(company_id, id)` FK pattern. |
| Event outbox | `core/app/Booking/Events/**`, migration `2026_11_15_000002_create_booking_event_outbox_tables.php` | Existing webhooks in chatbot bookings | **Defer.** Not needed for MVP flow. |
| Public catalogue, domains, signed intents | `core/app/Booking/Public/**` (Intent*, PublicDomain*, Redemption) | Front Desk contract (#614 area) | **Review only** for the Front Desk connected-mode handoff (replay and wrong-tenant refusal). Do not port the Intent signer; Front Desk pairing has its own contract. |
| Deposits and Stripe booking payments | `core/app/Booking/Public/Payment/**`, `Checkout/**` | Payment status is MVP; card deposits are not | **Defer.** |
| Recurrence, waitlist promotion rules, dispatch | Sidecar Recurrence files, Cleanto | — | **Defer.** |
| Cleanto admin, site builder, Central linking | `private/cleanto/**`, `core/**`, `scheduled/src/**` | — | **Reject.** |

## Gaps in Supercharged's booking module (`server/modules/chatbot/bookings/`)

1. No idempotency key on create.
2. No reschedule.
3. No staff on a booking; one calendar is the only resource.
4. No holds.
5. Cancel has no version check and does not record who cancelled.
6. No refusal of DST-ambiguous or nonexistent local start times.
7. No server-side price on the booking.
8. `blocked_range` exclusion constraint is a draft and has not run on Postgres.
9. Two booking tables exist: legacy `appointments` (user-scoped, nullable `company_id`, no overlap guard) and the chatbot booking tables. ChatGPT should pick one canonical table for MVP (DECISIONS REVIEW item).

### Where each gap stands (20 Dec 2026)

Checked against main on 20 Dec 2026 by Claude account 2. Merged means on main. Open means a draft PR waiting for review.

| Gap | Status |
|---|---|
| 1. Idempotency key on create | Merged: `bookings/idempotency.ts` and the 0052 request ledger. |
| 2. Reschedule | Merged: `reschedule-policy.ts`, which checks the version and excludes the booking being moved. |
| 3. Staff on a booking | Merged: `staff_user_id` on bookings. Staff weekly hours and time off came in 0056 (#715), with owner settings in #829/#838/#848. |
| 4. Holds | Deferred for the first release (bookings DECISIONS SL6). |
| 5. Cancel version and who cancelled | Merged: expected version plus `cancelled_by`. |
| 6. Daylight-saving refusal | Merged: `local-time.ts` refuses nonexistent and ambiguous local starts. |
| 7. Server-side price | Merged: the price comes from the service catalogue (0053 and `pricing.ts`). |
| 8. `blocked_range` on Postgres | Merged: 0052 derives it with a guard trigger, and it is tested on real Postgres. |
| 9. One canonical booking table | The chatbot booking tables (0052 onward) are the ones in use. |
| Daily breaks (`BreakWindow`) | Merged: #1255 (20 Dec). Breaks live inside the weekly hours JSON. No migration. |
| Minimum notice and start-time interval (`min_notice_minutes`, `slot_interval_minutes`) | Open: #1264. Migration 0083 puts both on the calendar, and owners edit calendar settings there. |

Still out of first-release scope: holds, deposits and card payments, recurrence (#706), staff who can only do some services (competency, #631), and the event outbox.

## Donor rules to carry over

**Idempotency**
- Key: native accepts `^[A-Za-z0-9._:-]{8,100}$`; sidecar `^[a-zA-Z0-9_-]{20,96}$`. Suggest the native rule.
- Store `sha256` of the canonical request. Same key and same hash → return the stored result. Same key, other hash → 409 conflict.
- Separate key spaces for create, cancel and reschedule, bound to the actor.
- A replay never reprices.

**Reschedule (sidecar)**
- New start must be in the future and at most 366 days ahead.
- Allowed only from confirmed or already-rescheduled states.
- The overlap check excludes the booking being moved.
- Lock the booking first, then the union of old and new staff, in sorted order.
- Duration of a shared order cannot change.
- Bumps `version`.

**Availability**
- Free time = weekly hours − time off − confirmed bookings − live holds, each widened by buffers.
- Grid aligned to local midnight (sidecar) or hours start (native and current Supercharged). Keep Supercharged's hours-start anchor; it is tested.
- Earliest slot = now + min notice.
- Only active statuses block staff time.

**Durations and limits**
- Service duration 5–1440 min (native CHECK); booking 15–720 min (sidecar). Supercharged uses 5–480. Pick one for MVP.
- Buffers ≤ 240 min; capacity 1–100; currency `^[A-Z]{3}$`.
- Range queries at most 31 days.

## Donor assumptions to remove

- Central/OIDC company identity (`CentralCompany`, `central_user_id`, `titan.company_id`). Use Supercharged auth and `withTenant`.
- MySQL `GET_LOCK` in the sidecar. Use Postgres transaction locks.
- Signed-envelope sidecar transport (`BookingEnvelopeSigner`, `InternalBookingClient`). Bookings are in-process.
- Site-builder bindings (`titan_site_*` tables, `NativePublicSite`).
- Cleanto table names and statuses (A, C, RS, R, CC, CS, CO, MN) as stored values. Use readable status names.

## Acceptance test scenarios (for ChatGPT's PRs)

1. Two parallel creates for the last slot of one staff member → one booking, one `slot_unavailable`.
2. Same idempotency key and body sent twice → one booking, same response.
3. Same key, different body → 409, no second booking.
4. Reschedule into a slot that overlaps only the booking itself → allowed.
5. Reschedule into another booking's slot → refused.
6. Reschedule to the past, or more than 366 days ahead → refused.
7. Cancel with a stale `version` → 409; cancel twice → `already_cancelled`.
8. Start time that does not exist on the spring DST change in `Australia/Melbourne` → refused. Ambiguous autumn time → refused.
9. 60-minute booking across a DST change ends 60 elapsed minutes later.
10. Time-off and day-off rows remove slots; a missing hours row offers no slots.
11. Live hold blocks the slot for others; expired hold does not; commit with the hold releases it.
12. Client-sent price ignored; booking carries the service price in cents.
13. Company A cannot read, book, move or cancel company B's booking (RLS and explicit predicate).
14. Approved quote turns the booking into a `visits` row on a `work_orders` row with the same staff and times.

## Not read in this pass

- `core/app/Booking/Public/Intent/**` and `Redemption/**` in depth (only classified).
- `integration/tests/**` (1268 files). Useful as more scenarios once the target slice exists.
- Sidecar Preview and Write groups beyond classification.

## Open decisions for ChatGPT (target owner)

1. One canonical booking table: extend the chatbot booking tables, reuse `appointments`, or use `visits` directly.
2. One canonical services table shared by booking and quoting (also raised in the Sorted map).
3. Holds in MVP or deferred.
4. Booking duration range: 5–480 (current) or 15–720 (sidecar).
