> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern: one native cleaning-business app, six lifecycle stages, 43 customer roles, five delivery surfaces and five public segments. Independent zero-hosted Free plugin and technical MVP have separate release gates. Source identifiers and dated evidence are not current product or deployment authority.

# Final architecture — reusable product integration map

Source of truth: [capability registry](donors/CAPABILITY_REGISTRY.json), [native integration register](donors/NATIVE_INTEGRATION_REGISTER.md), [donor inventory](donors/README.md). This is a navigation projection of 24 registered packages, not a second ownership registry or a claim of implementation. All original release gates, claims and issue owners remain unchanged. Review current source, licensing, tests and canonical boundaries before reuse.

## Experience and onboarding

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Mobile Workspace / Interface Runtime | [#788](https://github.com/Masterleeaus/Titan-Zero/issues/788) | One installed role-aware application shell with offline sync, scoped packs, generated UI, field workflows and recovery; assess complete Go/Hub/Core/Builder/Visual/Interface donor suite, not isolated widgets. |
| OnboardingPro — complete business onboarding and journey module | [#733](https://github.com/Masterleeaus/Titan-Zero/issues/733) | Complete provisioning, adaptive journeys, participants, evidence, learning and renewals; preserve simple native startup and optional advanced surfaces. |

## Customer Manager and Sales

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Customer Lifecycle / Growth | [#801](https://github.com/Masterleeaus/Titan-Zero/issues/801) | Complete lead-to-booking-to-retention workflow with CRM, communications, consent and service recovery; assess full customer and growth donor products; #772 retains acquisition ownership. |
| Unified notifications and communications | [#318](https://github.com/Masterleeaus/Titan-Zero/issues/318) | Complete notification pipeline, role preferences, provider adapters, receipts and replay protection; assess Titan Connect and canonical messaging infrastructure. |
| Conversational Service Commerce — complete native module | [#795](https://github.com/Masterleeaus/Titan-Zero/issues/795) | Extend existing native service-commerce selection, quote, booking, deposits, payments, resources and fulfilment. Architecture donor only; recover full functional sources where needed; isolate retail. |
| Titan Reach — complete acquisition and marketing suite | [#772](https://github.com/Masterleeaus/Titan-Zero/issues/772) | Campaigns, Flow and Pro whole-product assessment, preserve playbooks, automation execution, local presence, publishing, paid growth controls and service acquisition journeys. Canonical CRM, messaging, workforce and map owners; compare Reach Agent and Architect lineage before implementation. |

## Operations and Field

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Workforce Operations | [#706](https://github.com/Masterleeaus/Titan-Zero/issues/706) | Recover complete scheduling, dispatch, capacity, skills, execution and recovery modules; integrate existing scheduler and workforce authority; no second scheduler. |
| Titan AI Vision + Shield + Trust — field assurance suite | [#800](https://github.com/Masterleeaus/Titan-Zero/issues/800) | Complete visual intelligence, inspection/compliance, work evidence and signoff subsystem. Three complementary original products; canonical workflow capture to inspection to findings, remediation/reinspection, review, signoff and completion. Full source inventory and feature mapping required, not selected helpers. |
| Titan Maps Intelligence — geographic and field intelligence | [#959](https://github.com/Masterleeaus/Titan-Zero/issues/959) | Whole geographic intelligence product: territories, travel matrices, routes, geocoding, dispatch, fallback, consent-scoped tracking, offline spatial, provider quotas/health and controlled geographic discovery. |
| Titan Locker + Assets | [#928](https://github.com/Masterleeaus/Titan-Zero/issues/928) | Complete inventory, procurement, allocation, stock movement, job consumption, asset maintenance and custody workflows; assess both full plugins and shared resource contracts. |
| Titan People | [#929](https://github.com/Masterleeaus/Titan-Zero/issues/929) | Full employee lifecycle, leave, records and workforce integration; map all donor modules and supported jurisdictional configuration. Complete timekeeping, attendance, payroll runs, reconciliation and employee self-service; verify jurisdictional rules and canonical financial approvals. |

## Finance and quote intelligence

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Financial Engine + Ledger | [#927](https://github.com/Masterleeaus/Titan-Zero/issues/927) | Full financial engine and ledger package: costing, quote arithmetic, invoicing, receivables, reporting, forecasting and reconciliation; preserve original engines and tests where feasible; canonical invoices/payments remain host owned. |

## Shared intelligence and workforce

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Decision + Interaction Engines | [#735](https://github.com/Masterleeaus/Titan-Zero/issues/735) | Existing native deterministic intelligence foundation, one canonical capability catalogue and policy authority; preserve MVP scope and active #736 implementation. No second decision runtime; optional extensions under #738 and #859 retain release scope. |
| Titan Model Council / provider orchestration | [#930](https://github.com/Masterleeaus/Titan-Zero/issues/930) | Full council and provider routing, quorum, model selection, cost budgets, local/provider fallback and assurance; existing provider authority #710. |
| Titan Forge — workforce configuration and team builder | [#958](https://github.com/Masterleeaus/Titan-Zero/issues/958) | Whole workforce build specification, role catalogue, composition, entitlements, provider selection, template generation, validation and governed release lifecycle. Explicitly disposition developer-oriented features to Nexus/Code. |
| Titan Autonomy | [#931](https://github.com/Masterleeaus/Titan-Zero/issues/931) | Full governed autonomy engine, permissions, learning feedback, workflow orchestration and scheduled intelligence; canonical approvals and scheduling. |
| Titan Prime — complete mission and engine gateway module | [#851](https://github.com/Masterleeaus/Titan-Zero/issues/851) | Complete mission lifecycle, objectives, decisions, observations, delegations, checkpoints, approvals, persistence, optimistic concurrency, idempotency and engine gateways; reuse native mission/action journal and Fabric runtime rather than creating another gateway. |
| Titan MCP — complete governed tool integration module | [#364](https://github.com/Masterleeaus/Titan-Zero/issues/364) | Complete transport, tool discovery, invocation, scoped capability and provider health, audit and configuration; map privileged development/admin operations to separately authorized Nexus/Code/server administration. No arbitrary command/SQL endpoints or tenant access to privileged operations. |

## Governance, evidence and learning

| Existing package | Owning issue | Reuse boundary |
|---|---|---|
| Titan Signal / operational feed | [#921](https://github.com/Masterleeaus/Titan-Zero/issues/921) | Complete Signal engine with event ingestion/correlation, monitoring, anomaly detection, attention and feed projection; existing event bus and audit authority stay canonical. |
| Titan Risk + decision governance | [#859](https://github.com/Masterleeaus/Titan-Zero/issues/859) | Full Risk engine with dimensions, mitigation, exposure, constraints and approval recommendations; shared gateway pilot, canonical policy owner. |
| Titan AI Assurance | [#920](https://github.com/Masterleeaus/Titan-Zero/issues/920) | Complete assurance engine with evidence, calibration, verification, independent model evidence and evaluation; retain native decision contracts. |
| Titan Wisdom | [#922](https://github.com/Masterleeaus/Titan-Zero/issues/922) | Full Wisdom engine: outcome evidence, learning, feedback, memory/governance and intervention measurement; shadow-first canonical learning. |
| Titan Rewind | [#932](https://github.com/Masterleeaus/Titan-Zero/issues/932) | Full forensic and recovery engine, trace integrity, replay, snapshots, comparison, compensation and retention; no direct historical database restoration. |
| Titan Governance — complete oversight and policy control module | [#966](https://github.com/Masterleeaus/Titan-Zero/issues/966) | Whole human oversight control centre, decision timelines, autonomy/risk/trust/compliance evidence, escalations, guardrails and receipt projections; existing canonical policies, approvals, audit and broker remain authoritative. |

## Commercial and intelligence alignment

- Model Council, Forge, Prime and MCP are candidates for shared routing, team composition and tools, not parallel runtimes. #710/#1089 retain paid admission, tenant funding, monthly budgets and receipts; #707 retains commercial authority. No donor may bypass these gates. Zero/Infinity/Unity and Variation require explicit full-proposal contracts and evidence; package names alone do not prove those behaviors exist.
- Financial Engine + Ledger supports service costing and margin policy under #792/#927, not subscription billing authority. Customer Manager reuses mobile, customer growth, service commerce and notifications under canonical records; plugin-origin voice excluded and communications customer-funded. Free plugin remains local-only.
- Nexus consumes governed evidence and knowledge, never becomes a duplicate customer record or provider billing authority. Signal, Assurance, Wisdom, Rewind and Governance should project existing events and approvals.
- Prioritize existing native MVP work; full package assessment and later activation follow existing gates. No new claims, duplicate issues, or production activation from this map.
