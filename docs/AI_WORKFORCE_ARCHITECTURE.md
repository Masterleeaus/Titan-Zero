# Titan Zero — shared AI workforce architecture

> **Current scope (23 December 2026):** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern Learn → Launch → Operate → Expand → Automate → Scale. One native cleaning-business platform; independent Free and technical MVP gates remain separate from the Academy/launch/expansion commercial pilot. Historical evidence is not release certification.

## Four workforce levels

L1 reactive specialists/Assistant; L2 suggestive managers; L3 automated supervisors; L4 predictive orchestrators. Separate reporting rank from autonomy, capabilities, tenant permissions, entitlement, budget and verified evidence. The retained 146-agent catalogue is source material, not a launch gate. One runtime serves scoped Sales, Operations and Finance Administration. Other departments are post-MVP cleaning only. Governed autonomy requires 20 distinct independently verified correct outcomes and 30 supervised days, then explicit owner grant; fresh exact-transfer approval always required. #489/#958/#931/#966/#920; #1113 workflow instances. #1120 draft trials are separate and never grant action authority.


**Current target architecture — 19 December 2026.** This document is governed by the root [README](../README.md) and master roadmap [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615). It defines intended architecture, not a claim that every route, handler, provider or workflow is deployed and live.

## Lifecycle responsibilities

| Role | Launch | Operate | Expand |
| --- | --- | --- | --- |
| Assistant L1 | Explain approved learning, setup and cost assumptions | Answer and draft from canonical records | Compare service fit and identify learning gaps |
| Sales | First-customer plan | Enquiries, quotes and retention | Approved service positioning and campaign drafts |
| Operations | Equipment, SOP and readiness checklist | Scheduling, quality and field exceptions | Competency, capacity and equipment gap proposals |
| Finance Administration | Startup costs and break-even | Receipts, overdue accounts and contribution | Investment scenarios and actual service margins |

Use approved #631/#1321/#1118 knowledge and #1119 readiness; no course-completion authority, automatic market activation, invented demand or spend. Keep the three launch departments and existing scoped autonomy; no new model per role. Mentor guidance cites approved revisions and excludes assessor-only content.

## Mentor response contract

The reactive Assistant identifies the current authorized journey and responds with the next useful milestone, verified facts, editable assumptions, relevant approved lesson/SOP revision and a link to the native owner workflow. For feasibility, distinguish capital, fixed costs, variable costs, capacity and break-even; for specialist readiness, identify missing evidence rather than granting permission. No autonomous prospect contact, service activation, assessor decisions or guaranteed earnings. #474 owns behavior; #733/#1119 own journey state; #631/#1118 own knowledge and competency; #792 owns calculations.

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

### Three launch teams and deferred cleaning teams

1. Sales — enquiry qualification, lead follow-up, quote preparation and pipeline support.
2. Customer Service (post-MVP) — customer questions, booking assistance, status updates and escalation.
3. Growth (post-MVP) — consent-safe campaigns, reviews, reputation and retention workflows.
4. Operations — scheduling, dispatch, job coordination, staff workflows and exceptions.
5. Finance Administration — invoice preparation, payment-status monitoring, reconciliation support and approval-routed finance administration.

The nine reusable capability domains are shared skill/tool packs used by these teams. They are not nine separate products, agents or runtimes. Keep the exact catalogue aligned with approved product scope and verified release state.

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
- [#489 five Agent Teams and nine capability domains](https://github.com/Masterleeaus/Titan-Zero/issues/489)
- [#613 Smart Tasks](https://github.com/Masterleeaus/Titan-Zero/issues/613)
- [#364 real permissioned tool handlers](https://github.com/Masterleeaus/Titan-Zero/issues/364)
- [#365 platform epic](https://github.com/Masterleeaus/Titan-Zero/issues/365)

A patch README, issue checklist, prompt, registry entry or passing static test is not proof that a production handler or provider integration is live. Track implementation and acceptance evidence in the owning issue.
