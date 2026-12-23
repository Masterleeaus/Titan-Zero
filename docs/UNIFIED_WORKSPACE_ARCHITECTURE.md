# Titan Zero — final product architecture

Managed AI is the default paid funding option; discounted customer-funded BYOK is optional. Both require an explicit owner-set monthly company budget and request limits. The owner-approved internal managed ceilings recorded in #710 are A$20 Assistant and A$50 Team per business per month (Team includes Assistant); these are internal ceilings, not included customer allowances or default budgets. Production activation remains subject to #473/#707/#1089.

> **Current scope (23 December 2026):** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern Learn → Launch → Operate → Expand → Automate → Scale. One native cleaning-business platform; independent Free and technical MVP gates remain separate from the Academy/launch/expansion commercial pilot. Historical evidence is not release certification.

**Owner-directed product direction | 19 December 2026** · [Roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615)

Titan Zero is one conversational cleaning-business operating system supporting Learn → Launch → Operate → Expand → Automate → Scale. Public site https://titanzero.io; app https://titanzero.pro. Initial operating scope remains domestic, deep, bond and commercial; reviewed curriculum tracks become expansion candidates only after competency, safety and owner activation.

## Experience and distribution
One adaptive application, three server-scoped profiles: Business (exception-first activity, inbox, work, money, approvals), Field (next job, checklist, directions, photos, time, offline pending sync), Customer (services, quotes, bookings, invoices, payments, asset history, support). Persistent conversational composer plus structured screens; not chat-only. Business-branded portable Customer Manager works as website popup, embedded/full-page and optional installable PWA, with verified scoped context across channels. Secure links allow quote/payment actions without mandatory install or conventional account. No separate Solo/Go/Command/Hub application. See [Titan-Zero.md](../Titan-Zero.md) and #788/#790–#802. Use graphite/semantic discipline and accessible alternatives to swipe; separate needs-attention from governance approvals.

## Goal-led workspace
Prospects explore approved learning and launch costs before company setup. Owners choose start, operate or expand (#733); Academy (#631) and Expansion Centre (#1119) are native destinations, not new apps or identities. Existing businesses retain all records. Readiness previews versioned service, SOP, pricing, competency and equipment requirements before owner-confirmed activation. Command remains exception-first for active operations; no draft service appears to customers.

## Business workflow
Phone, email, SMS, WhatsApp, website and other verified channels converge in one canonical customer relationship and inbox. Qualify, estimate, issue quote, accept one version, book, assign, complete with evidence, issue invoice, reconcile payment, follow up overdue accounts and retain customers. No invented availability, prices or completion; pause collection on dispute or verified payment. Consent, opt-out, quiet hours, verified identity, idempotency and receipts apply. Optional phone/reception/missed-call service uses customer-owned provider accounts; no bundled call credits. Do not advertise or activate unverified providers.

## Quote intelligence
One task-based Service DNA estimator with industry-specific quantities, condition, productivity, equipment, consumables, travel, risk and burdened labour. Asset Passports preserve verified observations and service history. Separate costs, allocated overhead and opportunity cost; no double counting. Calculate deterministic price/margin floor, uncertainty and capacity; conditional/range/assessment quotes as appropriate. Offer genuine Budget/Standard/Professional scope, optional extras, reset/recurring pricing, flexible/standard/priority scheduling only against real availability, and economically justified immediate/7-day/14-day payment incentives. Reward customer choices that create real operational savings; protect consumer rights and quote total. Explicit acceptance, immutable selected version, approved variation and exactly-once canonical job/invoice. Calibrate against actual time, cost and quality; experiments optimise realised contribution per enquiry and capacity hour, not just acceptance. #792/#876/#878/#738/#922.

## Intelligence and commercial model
Smart Tasks deterministic-first. Assistant reactive/cited knowledge and drafts; explicitly confirmed user actions through canonical tools. Team includes Assistant plus a governed proactive workforce (cleaning only, native Sales/Operations/Finance roles). Zero constructs; Infinity challenges and proposes an alternative; Unity receives both full proposals and synthesises a third path, possibly merging or entirely new. Variation Engine creates validated alternatives; Learning uses measured outcomes. These are shared reasoning capabilities, not additional apps, independent agent hierarchies or mandatory model calls. Decision and Interaction Engines route work, policy and approvals; Nexus is governed knowledge/evidence and developer coordination, not a second customer database.

Scheduling & Enquiries Manager is one independent WordPress Free acquisition channel: local bookings, enquiries, customers, calendars, approved FAQ and deterministic Smart Tasks; zero Titan-hosted processing, telemetry, remote licence or artificial local caps. No duplicate advanced finance engine in PHP. Direct Titan Zero customers do not need WordPress. Both paid tiers include native business services and hosted customer experience; Team adds proactive workforce. Customer-owned AI and communications credentials/accounts, direct provider billing, no bundled consumption or markup. #707 and [plugin #584](https://github.com/Masterleeaus/Scheduling-Enquiries-Manager/issues/584) own the approved pricing/quota catalogue. Distinguish subscriptions, logical usage limits and provider spend budgets.

## Authority and delivery
One native identity, PostgreSQL migration registry, company scope, canonical writer per entity, shared runtime and tool/action registry. No Central/Logto or permanent donor authority. Standalone WP owns local bookings; connected mode has explicit canonical Titan authority, no duplicate fallback on ambiguous remote result. Use encrypted server-side managed and BYOK credential vault; never browser model keys. Preserve donor licence/provenance, existing tests, reviewed migrations, security and rollback. Technical MVP #473 (core business journey, reactive Assistant, four Smart Tasks, three teams, onboarding, deterministic routing) remains independent. Free directory gate is separate. Commercial flagship is the complete verified enquiry-to-payment journey after technical foundation; #637 tracks later work. No feature is live from source presence alone; staged provider, device, tenant, failure/recovery and cost tests before public activation. Follow START_HERE and existing issue owners, no duplicate tasks or code.

## Migration and integration owners
## Source-code migration owners

- Sorted → [#629 Business Management](https://github.com/Masterleeaus/Titan-Zero/issues/629) — [donor repository](https://github.com/Masterleeaus/Sorted).
- Scheduled → [#630 Scheduling & Dispatch](https://github.com/Masterleeaus/Titan-Zero/issues/630) — [donor repository](https://github.com/Masterleeaus/Scheduled).
- Skilled → [#631 Workforce, Learning & Competency](https://github.com/Masterleeaus/Titan-Zero/issues/631) — [donor repository](https://github.com/Masterleeaus/Skilled).
- Central → [#632 capability extraction and dependency retirement](https://github.com/Masterleeaus/Titan-Zero/issues/632) — [donor repository](https://github.com/Masterleeaus/Central).

Each workstream requires source-to-target inventory, provenance/licence review, retained/rejected scope, code adaptation, canonical data ownership, tenant/security tests, data reconciliation, rollback and staging evidence. Preserve donor repositories and data until acceptance. Do not create permanent donor API authorities, duplicate records or dual writers.

## Migration and release strategy

1. Inventory donor source, dependencies, data entities, migrations, licensing and consumers.
2. Map retained capabilities into canonical Titan Zero modules and resolve overlap before porting.
3. Port/adapt code into Titan Zero without copying separate app shells, auth systems or database authorities.
4. Migrate/reconcile data with tested rollback and one canonical writer per entity.
5. Prove fresh install, upgrade, tenant isolation, event replay and end-to-end enquiry → booking → quote → approval → job → staff eligibility → completion/evidence → invoice → payment.
6. Retire donor deployments only after production acceptance, support readiness and rollback proof.

## Cost and reliability principles

- Event-driven execution over continuous polling.
- Deterministic predicates and templates before model calls.
- AI only for ambiguity, classification, extraction, summarisation, drafting or bounded planning.
- Compact structured context, persisted summaries, caching and deduplication.
- Typed tool contracts, bounded outputs, model routing and per-company budgets.
- Atomic usage reservation and actual usage settlement.
- Human approval for externally visible, financial or irreversible actions.
- Pause/stop, retries, dead-letter handling and truthful outcome receipts.

## Delivery issues

- [#615 master roadmap](https://github.com/Masterleeaus/Titan-Zero/issues/615)
- [#471 native identity and tenant security](https://github.com/Masterleeaus/Titan-Zero/issues/471)
- [#474 shared AI runtime](https://github.com/Masterleeaus/Titan-Zero/issues/474)
- [#476 connector platform](https://github.com/Masterleeaus/Titan-Zero/issues/476)
- [#477 Front Desk integration](https://github.com/Masterleeaus/Titan-Zero/issues/477)
- [#489 five Agent Teams and nine capability domains](https://github.com/Masterleeaus/Titan-Zero/issues/489)
- [#613 Smart Tasks](https://github.com/Masterleeaus/Titan-Zero/issues/613)
- [#614 unified workspace acceptance](https://github.com/Masterleeaus/Titan-Zero/issues/614)
