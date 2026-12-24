# Titan Zero — shared AI workforce architecture

## Native PWA direction — 23 December 2026

The chatbot-derived native PWA is Titan Zero’s primary installable mobile interface, not a separate product. Desktop and PWA share React/TypeScript routes, identity, PostgreSQL authority, permissions, entitlements and intelligence. The customer embed is a restricted surface; installation is never compulsory. Learn → Launch → Operate → Expand → Automate → Scale is the commercial lifecycle. Independent technical MVP and Free WordPress release gates remain separate.

Ask Titan is reactive; proactive Sales/Operations/Finance teams retain separate scheduling, approvals and entitlement. Show current actual activity and receipts, not invented progress percentages.


> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [commercial catalogue #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One cleaning-business operating system, native identity and PostgreSQL authority; Learn → Launch → Operate → Expand → Automate → Scale; three scoped portals and five delivery surfaces; 43 customer business roles; five pricing segments; independent zero-hosted Free WordPress plugin. Source inventory, dated evidence and legacy identifiers never authorize current product scope.

## Four workforce levels

Exactly **43 customer business runtime roles**: 6 L4 lifecycle orchestrators (#1373), 9 L3 cross-stage managers (#1374), 15 L2 specialists (#1375), 13 L1 deterministic workers (#1376). The 15 internal platform identities (#1372) and 11 shared infrastructure identities (#1387) are outside the customer roster. The legacy 146-role / 900-capability / 2,932-binding source registry is migration evidence (#1377), not a launch roster. Service DNA is the shared dynamic technical advisor, not a 44th role. Sales, Operations and Finance are delivery slices, not a parallel department hierarchy. Finance & Cash Control and Governance & Safety have cross-stage vetoes. Assist → Suggest → Automate → Predict is earned independently of rank, plan and permissions; 20 independently verified distinct correct outcomes, at least 30 supervised days, explicit owner grant; regression revokes/pauses; outgoing transfers/refunds always require fresh exact owner approval.

Five public segments: Free — Smart Tasks, Solo Operator, Small Team, Large Team, Multi-Location / Multi-Site. Assistant and Team are runtime capability labels, not subscriptions. Solo reactive/assistive; Small one selected Booking-to-Payment or Lead-to-Booked pack; Large all three core packs including Retention & Gap-Fill; Multi branch-aware orchestration subject to readiness. All paid segments include native quotes and invoices. Managed/BYOK require explicit monthly business budget and request caps, managed also approved internal ceiling. No included credits implied; Free zero hosted inference; no surprise charges. [Pricing strategy](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/pricing/titan-zero-five-tier-strategy.md) and #707 govern indicative prices and approval.


**Current target architecture — 23 December 2026.** This document is governed by the root [README](../README.md) and master roadmap [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615). It defines intended architecture, not a claim that every route, handler, provider or workflow is deployed and live.

## Product contract
See [final product architecture](FINAL_PRODUCT_ARCHITECTURE.md). Zero constructs, Infinity challenges and offers an alternative, Unity synthesises both; Variation creates validated choices. These are shared reasoning orientations within operational teams, not separate products. Free is local deterministic; paid managed or BYOK with mandatory owner-set company monthly budgets and per-request limits, consent/approval and receipts. Technical MVP and flagship have separate gates.

## Product boundary and authority

Titan Zero is the **only Titan Zero business application**. The public website is [titanzero.io](https://titanzero.io); the registration, login and authenticated workspace entry point is [titanzero.pro](https://titanzero.pro).

Titan Zero owns native user authentication, sessions, recovery, companies, memberships, roles, permissions, entitlements, audit, the target application database and its ordered migration registry. Central and Logto are retired from the target architecture. Do not build Central OIDC, Logto, Central-issued entitlements or a separate identity/control plane.

Sorted, Scheduled and Skilled are donor repositories only. Required capabilities are migrated into Titan Zero modules under:
- Sorted Business Management — [#629](https://github.com/Masterleeaus/Titan-Zero/issues/629), [donor source](https://github.com/Masterleeaus/Sorted).
- Scheduled Scheduling & Dispatch — [#630](https://github.com/Masterleeaus/Titan-Zero/issues/630), [donor source](https://github.com/Masterleeaus/Scheduled).
- Skilled Workforce/Learning/Competency — [#631](https://github.com/Masterleeaus/Titan-Zero/issues/631), [donor source](https://github.com/Masterleeaus/Skilled).
- Central capability extraction and dependency retirement — [#632](https://github.com/Masterleeaus/Titan-Zero/issues/632), [donor source](https://github.com/Masterleeaus/Central).

Scheduling & Enquiries Manager is the first independent WordPress acquisition channel in the five-plugin suite. Its standalone Free local booking must continue to work without Titan Zero. Connected/hosted functionality uses signed, authenticated and tenant-scoped Titan Zero APIs. External provider OAuth (Google, Microsoft, Xero, calendars, messaging, etc.) is per-company in Titan Zero's encrypted connector credential vault and is separate from user authentication.

During staged migration, donor APIs may exist as temporary adapters only. They are not permanent authorities. Do not create duplicate canonical records, dual writers or direct cross-product database writes. Do not retire donor code/data until migration, reconciliation, rollback, licensing/provenance and staging acceptance are evidenced.

## AI operating model

- **AI Assistant (reactive):** responds to user requests and performs explicitly requested, permissioned work.
- **AI Agent Teams (proactive):** pursue bounded authorised goals and respond to subscribed events, with checkpoints, approvals, pause/stop and audit receipts.
- **Smart Tasks (automated):** execute defined schedules and event-triggered workflows. Deterministic logic runs first; AI is a narrow optional step for ambiguity, extraction, classification, summarisation or bounded planning.

All modes share one runtime, context/knowledge layer, policy engine, permissioned tool registry, connectors, usage budgets, approvals, audit and execution pipeline.

### Canonical workforce delivery slices

Customer workforce: 43 roles (6 L4 lifecycle orchestrators, 9 L3 cross-stage managers, 15 L2 specialists and 13 L1 deterministic workers); 15 internal platform and 11 infrastructure identities outside the customer roster. Sales, Operations and Finance are functional delivery slices. Rank, commercial entitlement, competence and autonomy are independent. #489/#1372–#1377/#1387.

Technical MVP acceptance proves Sales quote-follow-up, Operations job/assignment exception and Finance overdue review within the canonical hierarchy. Other approved customer, growth, supply and assurance workflows activate only through verified capabilities, gates and pack entitlements, never additional teams or schedulers.


## Agent execution contract

1. **Trigger:** inbound message, voice event, approved workflow, schedule or human instruction, with recorded origin and consent.
2. **Context:** verified Titan Zero identity, active company membership, roles, entitlements and bounded knowledge sources. Reject untrusted tenant IDs and prompt-injected tool instructions.
3. **Plan:** model output can classify, draft or recommend. A plan itself has no authority to mutate business records.
4. **Policy:** deterministic engine checks tool allowlist, schema, risk, company/object scope, consent, spend limits and human approval requirements.
5. **Execute:** approved tool calls a Titan Zero module through its typed internal contract; mutating calls carry idempotency keys.
6. **Receipt:** store outcome, correlation, redacted audit trail, retries and errors; communicate pending/failed/completed truthfully.
7. **Recover:** timeout, duplicate webhook, revoked authorization, human takeover and provider outage fail closed or reconcile safely.

## Customer communication requirements

- Unified inbox and conversation history with company scoping, participant identity, assignment and audit receipts.
- Consent and suppression for marketing; provider-specific call/SMS/email rules, opt-out and retention controls.
- Signed or strongly authenticated webhooks, raw-body validation where required, replay protection, URL allowlists for remote media and secret rotation.
- Voice tools cannot place calls, charge, reschedule or modify bookings without deterministic authorization and verified customer/company scope.
- Provider adapters must report real availability and failures; a configured adapter or UI alone does not establish end-to-end operation.

## Connector lifecycle

Discover manifest → verify licensing/provenance → register allowed capabilities → company-scoped OAuth/secret provisioning → test least-privilege API access → initial sync → incremental replay/idempotency → revocation and credential rotation → audit and deprovision. External systems may be synced where the customer owns them; Titan donor modules are internal Titan Zero capabilities, not third-party SaaS connectors.

## Validation matrix

| Area | Minimum evidence |
| --- | --- |
| Agent tools | Schema validation, allowlist, authorization, approval, idempotency and audit tests |
| Identity | Cross-company denial, revoked access, expired entitlements and service-audience checks |
| Voice | Real sandbox call/webhook, signature verification, replay and outage tests |
| Messaging | Consent, suppression, opt-out, delivery receipts and retry behaviour |
| Booking | Titan Zero booking authority, conflict and timeout recovery |
| Integrations | Per-company credential isolation, rotation, webhook replay and provider sandbox |
| Operations | Observability, rate/abuse controls, redaction, rollback and escalation |

## Token and cost discipline

Prefer deterministic rules, event handlers and templates. Invoke AI only where reasoning materially improves the result. Use compact structured context, persisted summaries, caching, deduplication, bounded output, model routing and per-task/company budgets. Do not run permanent agent swarms or unnecessary polling. Reserve usage before model execution and settle actual usage.

## Delivery records

- [#474 shared AI runtime](https://github.com/Masterleeaus/Titan-Zero/issues/474)
- [#489 canonical 43-role workforce](https://github.com/Masterleeaus/Titan-Zero/issues/489)
- [#613 Smart Tasks](https://github.com/Masterleeaus/Titan-Zero/issues/613)
- [#364 real permissioned tool handlers](https://github.com/Masterleeaus/Titan-Zero/issues/364)
- [#365 platform epic](https://github.com/Masterleeaus/Titan-Zero/issues/365)

A patch README, issue checklist, prompt, registry entry or passing static test is not proof that a production handler or provider integration is live. Track implementation and acceptance evidence in the owning issue.
