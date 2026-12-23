# Titan Zero — Conversational Workspace & PWA

> **Current scope (23 December 2026):** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern Learn → Launch → Operate → Expand → Automate → Scale. One native cleaning-business platform; independent Free and technical MVP gates remain separate from the Academy/launch/expansion commercial pilot. Historical evidence is not release certification.

## Commercial lifecycle and implementation ownership

| Stage | Native outcome | Owning issues |
| --- | --- | --- |
| Learn | Reviewed technical/business lessons, practical assessment and verified competency | #1321, #631, #1118 |
| Launch | Goal-led onboarding, cost scenarios, service setup and first-customer plan | #733, #792, #772 |
| Operate | Enquiry, quote, booking, job, evidence, invoice, receipt and retention | #629, #630, #1113, #684 |
| Expand | Evidence-based opportunity discovery, readiness packages and owner-approved service activation | #1119, #1098, #738 |
| Automate | Deterministic Smart Tasks, reactive mentor and governed departmental teams | #613, #474, #489 |
| Scale | Staff competency, capacity, equipment, quality and verified contribution | #706, #929, #928, #800, #878 |

Academy is a commercial acquisition pathway, not a separate LMS. A versioned launch/expansion package connects approved learning, service scope, cost assumptions, equipment, safety/insurance/site requirements, SOPs, checklists, pricing and marketing drafts. Activation previews changes and provisions canonical records idempotently after explicit owner approval; preserve existing operations. Course completion alone never authorizes specialist work. No fabricated accreditation, demand, earnings or readiness. Higher-risk work requires qualified review and applicable site/manufacturer requirements. Technical MVP and independent Free certification are not gated on the full curriculum; commercial pilot acceptance is separate (#473). Existing entitlements, consent, budgets, earned autonomy and exact outgoing-money approval remain binding.

## Current architecture and release priorities — 19 December 2026

Titan Zero is one **cleaning-business operating system**, supporting **Learn → Launch → Operate → Expand → Automate → Scale**. The application is [titanzero.pro](https://titanzero.pro); marketing is [titanzero.io](https://titanzero.io). Aspiring owners, established operators and staff use one native identity, PostgreSQL authority, typed workflows and shared intelligence. Initial operational services remain domestic, deep, bond and commercial; residential/commercial/carpet-upholstery are the commercial pilot. The 23 curriculum tracks and shared property-maintenance module are expansion candidates subject to approved content, practical competency, safety, insurance and owner activation; handyman/general trades excluded.

1. **Immediate:** independent local Free Scheduling & Enquiries Manager directory release and technical MVP/security/CI/staging; keep native deterministic and manual lifecycle usable. Complete shared AI admission/runtime, reactive Assistant, four Smart Tasks and Sales/Operations/Finance workforce.
2. **Flagship acquisition (P1):** thin approved cleaning Service DNA (#1118) and three opt-in hosted draft-only trials (#1120): enquiry/photo to three-tier quote, unanswered enquiry to follow-up draft, completion evidence to QA/invoice draft. Proposed 10 successful runs per workflow (10–15 only after cost review); approved funding and hard cost cap, explicit consent and one ledger required. No send, binding quote/booking, invoice issue, transfer, autonomy grant, automatic billing or conversion. Free local functionality is permanent and makes zero Titan-hosted AI calls. Report measured or explicitly estimated time savings; drafts are not collected revenue.
3. **Commercial flagship:** explicit conversion to Assistant or Team, and verified Booking to Payment (#1113), including enquiry, qualification, quote, booking, assignment, service, completion evidence, invoice, verified inbound payment/reconciliation and retention. Australian direct PayID/bank transfer/cash (#1115 P0), no Titan processing surcharge; bank/provider fees may apply. Cards optional.
4. **Commercial learning and expansion:** prioritize Academy (#631/#1321), goal-led onboarding (#733), approved Service DNA (#1118), expansion packages (#1119), acquisition (#772) and pricing (#792) alongside Booking to Payment. Pilot reviewed services first, then extend to the full curriculum. Quality (#800) and staged independent plugins (#1121) follow their own gates; international payments #356 and external API #1117 retain their later phases.
5. **LAST / P3:** public capability/workflow API commercialisation (#1117, SaaS/WaaS/CaaS), agent-readable storefront/protocols (#1127), hands-free field evidence (#1128), on-site variation UX (#1129), shadow/replay product (#1130), partner overflow (#1131), signed portability bundle (#1132). No implementation or launch of these deferred products before earlier priorities are verified and owner authorizes the phase. Native internal typed APIs, existing core variation, evaluation/security, ordinary exports/privacy and signed WordPress bridge remain current work.

Three tiers: permanent local Free Smart Tasks (no hosted AI), paid reactive Assistant L1, paid Team with L2 suggestive managers, L3 automated supervisors and L4 predictive orchestrators. A role's rank, specialty, permitted capabilities, tenant permissions, autonomy, entitlement, budget and evidence are independent. One runtime; only scoped launch roles, no model per agent. Deterministic first, selective model reasoning where justified. Mandatory owner-set monthly company AI budget for both managed and BYOK funding, plus per-request/domain/field caps; managed additionally has Titan's approved internal ceiling. All calls, retries, embeddings and fan-out share atomic reserve/settle accounting. No fixed included managed AI allowance/default is approved; #707/#1089 govern. Communications customer-funded/direct billed; plugin-origin voice/missed-call excluded. No new single-workflow tier or pricing approved.

Twenty independently verified distinct correct outcomes and 30 supervised days per company/domain/action/risk are review evidence, never an automatic grant. Before any grant, require the persisted supervision interval (start, current status, continuity/interruptions and policy revision), independently verified scoped evidence, current effect classification, current owner approval and revocation/expiry checks. AI operational output requiring viewing or staff confirmation remains qualified; no self-approval. Every outgoing business-money transfer requires fresh exact-transaction authenticated owner approval, regardless of amount, rank or mandate. No automatic payout/refund.

[Roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615) · [Delivery register #637](https://github.com/Masterleeaus/Titan-Zero/issues/637) · [Release #473](https://github.com/Masterleeaus/Titan-Zero/issues/473). Technical MVP, standalone Free and paid flagship are separate acceptance gates. Scope is not production certification.

**Product specification and development README | 18 December 2026**

Titan Zero is one application, one identity, one shared business data model and one governed intelligence system. The chatbot is not merely a website question-and-answer widget: it is the conversational interface to the business, a virtual customer manager and a role-aware progressive web app (PWA).

- Application: [titanzero.pro](https://titanzero.pro)
- Marketing website: [titanzero.io](https://titanzero.io)
- Design preview: [Titan Zero Site](https://titan-zero.titan-zero.chatgpt.site)
- Repository: [Masterleeaus/Titan-Zero](https://github.com/Masterleeaus/Titan-Zero)

The former Supercharged, Sorted, Scheduled, Skilled, Synced, Titan Go, Hub, Command, Solo and Academy names refer to historical products, capabilities, source donors or design experiences, not separate target applications. Preserve their useful behaviour within Titan Zero. Scheduling & Enquiries Manager is the first independently usable WordPress Free plugin with an optional signed, tenant-bound connection to Titan Zero.

## 1. Product purpose

The controlling [final product architecture](docs/FINAL_PRODUCT_ARCHITECTURE.md) defines the enquiry-to-payment flagship, pricing boundaries, Service DNA and Asset Passports, reciprocal-value variation and three reasoning orientations. The customer widget is expandable to a full-page embedded/hosted experience and optional PWA; customer link actions do not require installation. Paid AI supports managed or BYOK with mandatory owner-set monthly cap and request limits; optional communications are customer-funded and directly billed. Native optional voice requires verified configuration; plugin-origin voice/missed-call excluded.

A person should be able to ask, see, decide and act in one continuous interaction. Chat is a primary interface alongside conventional dashboards and forms, not a replacement for every screen. The same business record, permissions and workflow apply whether an action starts in the PWA, website widget, native dashboard, staff device or supported messaging channel.

The interface must be plug-and-play: simple setup, sensible defaults, minimal typing, clear next actions, accessible controls and progressive disclosure of advanced options. Users can switch between chat, compact cards and full operational screens without losing context.

## Business workspace navigation

Six operational workspaces plus native Academy and Expansion Centre entry points: Command (exception-first briefing, human attention, governance, activity stream), Customers (relationships, assets and history), Sales (enquiries, estimates, quotes, campaigns and experiments), Operations (bookings, jobs, staff, routes and quality), Finance (invoices, payments, overdue accounts and profitability), Intelligence (Smart Tasks, Assistant, Teams, knowledge and governance). Inbox and Ask Titan are global. Command shows six actionable indicators: decisions, enquiries, open quotes, today's jobs, available capacity and overdue payments. Move detailed revenue and cash charts to Finance; keep compact schedule and agent activity previews. All views use shared canonical records and permissions. Preserve accessible mobile navigation and avoid duplicate writers. This is the proposed interface target, not a claim of implemented screens.

## Goal-led mentoring and commercial experience

Ask Titan uses the same scoped Assistant runtime for four contexts: aspiring owner (next launch milestone), expanding owner (feasibility and readiness gaps), active operator (exceptions and decisions), and staff (approved contextual SOP guidance). Show evidence, assumptions and next native action. Do not create separate assistants, authority or model ledgers.

The startup workspace presents learning progress, startup budget, readiness checklist and first-customer plan. Expansion presents opportunity comparison, existing customer overlap, equipment and competency gaps, editable base/downside/upside economics and activation preview. Existing operational navigation remains available. Preserve journey progress across sessions; no fake live records, automatic activation or unsupported claims.

## 2. Role-aware experiences

| Audience | Primary functions |
| --- | --- |
| Customer | Service discovery, enquiries, service catalogue and pricing, quote selection, booking/rescheduling/cancellation, payments, job status, evidence where authorised, support, reviews and follow-up. |
| Worker | Assigned jobs, daily schedule, directions, job details, checklists, instructions, time and attendance, photographs, notes, signatures, completion evidence, team communications, offline work and training. |
| Owner/manager | Activity briefing, decisions and approvals, scheduling and dispatch, customer relationships, quotes, invoicing, staff availability, marketing, exceptions, performance and agent supervision. |

These are authenticated capability profiles of the same application. One person may have more than one authorised role. Role switching is presentation only; server-verified company membership and permissions determine access. Anonymous prospects receive a restricted public experience and cannot access private records. Use explicit customer invitation or verification for sensitive actions.

## 3. Conversational interface and generative UI

- Persistent composer supporting text, voice and attachments where configured; conversation history, drafts, search, unread status, accessible streaming and human handoff.
- Shared conversation context, subject to access and privacy boundaries, across channels and devices; interruption recovery and duplicate event handling.
- Interactive responses rendered from versioned, allowlisted schemas: cards, buttons, choices, forms, tables, calendars, progress indicators, job details, payment links and evidence previews. Provide accessible text fallback when rich rendering is unavailable.
- Expand a message into a focused workspace or conventional form, then return to the same conversation. Use existing data, business actions and state rather than building separate mini-app backends.
- Unified search/command entry (Omnibox), role-sensitive shortcuts, configurable navigation, activity feed, briefing cards and approvals. The published Site demonstrates archive/send-to-Zero swipe interactions; provide keyboard and explicit button alternatives.
- Direct dialogue with authorised AI workers, transparent handoffs, suggested next steps, approvals and resulting receipts; no fabricated completion or unauthorised disclosure.
- Customer bot branding, tone, languages, welcome messages, allowed capabilities, escalation rules, knowledge and channel configuration. Preview, publish, pause and rollback the bot independently of core business availability.

Generated UI is constrained presentation, not arbitrary executable code. Buttons map to validated action identifiers; every consequential action goes through the canonical server permission and approval path.

## 4. Customer manager: service-to-payment lifecycle

The customer-facing chatbot should behave like a competent virtual receptionist and customer manager, not a generic FAQ bot.

1. **Enquiry:** identify the service, location, timing, urgency and requirements; capture consent and verified contact details as needed; create or match a canonical enquiry/customer record without duplicate creation.
2. **Service catalogue:** show approved descriptions, inclusions, exclusions, service areas, available options, pricing and policies. Ask targeted follow-up questions if information is missing; escalate unusual work.
3. **Quote:** use canonical pricing and estimation; where appropriate present Budget, Standard and Professional alternatives with explicit scope, price, exclusions and validity. Optional photo/evidence-based estimate must disclose uncertainty and obtain review when required. Do not invent prices or discounts.
4. **Booking:** display genuinely available capacity. Offer flexible, standard or priority appointments when configured. Flexible bookings may allow route optimisation in exchange for an approved lower price; priority may provide a defined earlier service window where capacity permits. Confirm timezone, service location, policy and selected option before submitting.
5. **Service:** send consented confirmations, reminders and status updates; make reschedule/cancel requests through the native booking rules; provide customer-authorised tracking and human help.
6. **Completion:** show approved completion evidence, record issues, request feedback and offer rebooking or recurring service when relevant.
7. **Invoice/payment:** display the actual invoice and balance, payment methods and secure provider links. Optional immediate/7-day/14-day payment incentives require approved policy, lawful terms and transparent totals. Record payment only after verified receipt or authorised reconciliation; never request card secrets in chat.
8. **Follow-up:** send permissioned quote reminders, missed-enquiry replies, invoice reminders, satisfaction checks and relevant offers; respect suppression, frequency limits and opt-outs.

A cleaning-business example: a customer submits photos and requests an end-of-lease clean, selects a clearly scoped quote, chooses an available flexible or standard appointment, receives confirmation, receives an authorised completion summary, pays through a secure link and is offered a review. All records belong to the same business workflow.

## 5. Field workspace

- Daily/weekly schedule, assigned jobs, customer/site details subject to role, travel and routing information, job instructions and work orders.
- Start/pause/resume/complete work, time capture, checklist execution, notes, photos, attachments, customer signature and issue/escalation capture.
- Offline-authorised work packs, encrypted local storage where supported, explicit queued/sent/conflict status and safe reconnect.
- Device permissions for camera, microphone, location, file selection, notifications and other supported capabilities; request only when needed, show denied/unavailable alternatives.
- Team communication, supervisor handoff, changes to assigned work, safety alerts and training/skills access; do not expose unnecessary customer or employee data.
- Completion packets enter existing job review, billing and customer follow-up workflows; no offline or frontend bypass of approvals.

## 6. Owner and manager workspace

- Conversational activity briefing prioritising exceptions and required decisions, plus conventional dashboard navigation.
- Enquiries, sales pipeline, jobs, booking calendar, scheduling/dispatch, staffing, customer history, quotes, invoices, payments and business performance.
- Review AI proposals with supporting facts, consequences, options, risk, approvals and receipts. Approve, amend, reject or escalate.
- Configure service catalogue, pricing policies, availability, payment rules, communication preferences, knowledge, Smart Tasks and agent teams.
- Delegate tasks to authorised teams; surface progress, dependencies, handoffs and failure recovery. Retain human control over high-risk actions.
- Marketing capability: consented outreach, campaign variants/A-B evaluation, quote follow-up and customer retention where authorised and implemented.

## 7. Unified intelligence

Reuse the existing shared AI runtime, Decision Engine, Interaction Engine, typed tools, events, capability domains and canonical workflows. Do not introduce a separate chatbot AI backend or direct browser-to-model bridge.

| Product entitlement | Behaviour |
| --- | --- |
| Smart Tasks | Deterministic-first automations and bounded AI where genuinely required; free baseline, configurable outcomes and usage controls. |
| Assistant | Reactive AI assistance when asked; prepare permitted actions, explain options and submit through governed tools. |
| Team | Proactive/predictive AI workers organised into authorised departments and roles, with supervision, handoffs and approval boundaries. |

Entitlements grant availability of functionality, not authority over a record. Model calls are server-only, budgeted and measured; the core workflow remains functional without an AI provider wherever deterministic rules suffice. Proposals are not receipts. The planned sales, operations and finance teams use shared tools, not duplicate business engines; additional teams and advanced autonomy remain subject to release scope.

For complex decisions, optional decision variants may include Titan Zero (constructive proposal), Titan Infinity (adversarial challenge) and Titan Unity (independent synthesis of both proposals), or other approved policies. Use multiple perspectives only when value justifies their cost and risk; routine tasks stay deterministic. This is a proposed decision method, not a claim that three variants are live. Tiered customer options are separate from multi-agent reasoning.

## 8. Omnichannel communications

One channel-neutral conversation and action contract supports the native PWA, website embed/widget and configured messaging providers such as WhatsApp, Telegram, Messenger and Instagram; SMS, email and voice use shared connectors where supported. External channels degrade gracefully to supported messages, buttons, media or secure PWA links. Provider signatures, account bindings, consent, template windows, rate limits, deduplication, retries and delivery receipts must be enforced. A phone number or channel identity alone does not establish authority for sensitive records.

Human operators can view authorised inboxes, assign conversations, use canned responses, intervene, review transcripts and hand back to the bot. Never claim that an unconfigured channel is connected or a message has been delivered without evidence.

## 9. Knowledge, training and administration

- Approved company knowledge: FAQs, website content, documents, services, policies, pricing, structured business data and authorised knowledge packs. Validate sources, freshness, tenant scope and retention; use safe fallback or escalation if no reliable answer exists.
- Builder wizard: identity and branding; capabilities and policies; knowledge/training; channel setup; preview/test; publishing and embed instructions. Configure from existing company setup rather than duplicating records.
- Academy is a primary customer entry point for aspiring owners and established operators, with approved catalogue, learning progress, practical assessment and competency evidence (#631/#1321). Expansion Centre (#1119) compares opportunities, costs and readiness; owner-approved activation hands off to native operations. Staff receive contextual approved job guidance. No separate LMS or automatic credential grant.
- Administration: bot lifecycle, permissions, contacts, inbox, knowledge, analytics, usage/cost controls, audit history, recovery and escalation settings. Minimise personal data and restrict its access.
- Track response quality, unresolved requests, handoff rate, confirmed conversion/booking outcomes and real provider costs rather than invented vanity metrics.

## 10. PWA and local-first operation

One responsive, installable web application with a common shell, native identity and server-authorised role profiles. Preserve mobile-first layouts while retaining desktop workflows.

| Capability | Requirement |
| --- | --- |
| Installation | Valid manifest, icons, scoped service worker, install guidance, app update/recovery; feature-detect browser support. |
| Offline shell | Static assets and safe fallback; never indiscriminately cache authenticated API responses. |
| Local data | Partition per company/actor; bounded authorised IndexedDB records, optional encrypted vault, local drafts, attachments and search; clear data on logout or company switch. |
| Work packs | Server-issued authorised subsets, expiry, quota limits, revocation handling and explicit freshness indicators. |
| Outbox | Durable idempotent commands, retry/backoff, deduplication, offline and reconnect indicators, conflict capture and human reconciliation. |
| Sync | Foreground/manual sync and supported background sync; version checks, receipts, replay protection and no silent lost work. |
| Device access | Permission-safe camera/mic/location/files/push capabilities and accessibility fallbacks. |
| Resilience | Handle weak network, offline/online transitions, interrupted uploads, stale data, service worker upgrades and unsupported devices. |

Offline actions are drafts or queued intents until the server accepts them. Do not allow offline cached roles, entitlement state or browser code to grant authority. Never mark a payment, booking or job completed solely on a local acknowledgement.

## 11. Security, data and action authority

- One canonical tenant/company, actor identity and record owner. All reads, writes, tools and channel binding enforce server-side scope and permissions.
- Shared native authentication, least privilege, revocation, consent, retention, audit and redaction. Never place provider credentials in the browser.
- Validate inputs, attachments, generated UI, webhook signatures, tool schemas, policies and action targets. Treat user messages and retrieved content as untrusted data.
- Prepare -> validate -> approve when required -> submit to canonical handler -> verify receipt -> update visible outcome. Use idempotency/correlation IDs and durable events.
- Protect payments, refunds, account changes, mass messaging and sensitive customer/employee data with explicit appropriate confirmation/approval and provider checks.
- Preserve independent WordPress Front Desk booking when disconnected; hosted capabilities use signed tenant-bound integration.
- No parallel business record stores or independent chatbot, PWA, agent or payment authority. No production data or secret material in donor archives.

## 12. Existing implementation and source donors

Status terminology: **source present** means files were located; **preserved** means copied and verified in a donor branch; **target** means desired behaviour; **operational** requires mounted, tested, release-approved evidence. A donor archive, compiled preview, feature flag or passing isolated unit test does not establish production readiness.

| Source | Relevant material | Disposition/status |
| --- | --- | --- |
| [Native chatbot module](server/modules/chatbot/) | Runtime, builder, channels, widget, bookings, commerce, customers, inbox, knowledge, generative UI, voice, events, workers, contracts and wiring | Source present; verify actual mounting, flags, dependencies and complete workflow. |
| [Native builder](client/src/pages/chatbot-builder/) and [administration](client/src/pages/chatbot-admin/) | Setup steps, configuration, training, channels, embeds, contacts, analytics | Source present; verify reachability and end-to-end behaviour. |
| [Existing PWA notices](client/public/chatbot-pwa/NOTICE.md) and [builder notices](client/public/chatbot-builder/NOTICE.md) | Limited previously ported PWA and builder assets | Partial donor preservation, not full PWA. |
| [Clean-Hub v7.0 donor](https://github.com/Masterleeaus/Clean-Hub/tree/e31a20b03c8169b09a83e9f8236befec12acb703/app/Extensions/Chatbot) | Complete extension lineage, local-first WorkCore, offline, generative UI, multi-role interfaces, skills, governance and messaging | Preserve complete modules; adapt to native TypeScript contracts, not a duplicate Laravel runtime. |
| [Source recovery PR #1053](https://github.com/Masterleeaus/Titan-Zero/pull/1053) | Chatbot Source Files/ — v7.0, unique v6.9, supporting/related extensions, selected v6.14 library files and published Site assets | Preserved on recovery branch; check PR status before relying on paths in main. Remaining Library comparisons incomplete. |
| [Published Titan Zero Site](https://titan-zero.titan-zero.chatgpt.site) | Responsive shell, role/activity briefing, navigation, cards, branding and conversational design | Public illustrative preview. Compiled HTML/JS/CSS captured, not complete editable TypeScript project. Recover original source separately. |
| Titan PWA Workspace, Universal Workspace v3, Interface Runtime, Mobile Core, Go/Hub/Command archives | Additional typed surface contracts, offline storage/sync, worker handoffs, generative UI and role-specific workflows | Candidate donors; recover original packages/tests, compare modules and record reuse/adapt/exclude with evidence. |

Reuse the complete working subsystem rather than cherry-picking isolated helper functions. Record source commit/path, licence, dependencies, original tests and canonical target mapping. Exclude direct browser model-provider calls, legacy independent identity/tenancy and duplicate domain writers.

## 13. Delivery sequence and acceptance

This document defines the intended complete product, not a change to existing release gates. Follow [START_HERE.md](START_HERE.md), [MVP scope](docs/MVP_SCOPE.md), [unified intelligence architecture](docs/UNIFIED_INTELLIGENCE_ARCHITECTURE.md) and the owning issues. The PWA and customer chatbot expansion are governed by [#788](https://github.com/Masterleeaus/Titan-Zero/issues/788), [#790](https://github.com/Masterleeaus/Titan-Zero/issues/790), [#48](https://github.com/Masterleeaus/Titan-Zero/issues/48), [#798](https://github.com/Masterleeaus/Titan-Zero/issues/798) and the [post-MVP register #637](https://github.com/Masterleeaus/Titan-Zero/issues/637). Do not silently promote deferred work into the core MVP.

- [ ] Reconcile donor inventory, recover original Site project, verify licences and dependencies and map complete modules to canonical production paths.
- [ ] Verify shared authentication, tenant scope, intelligence runtime, tool/event contracts and current chatbot route/feature flag wiring.
- [ ] Integrate one adaptive React/TypeScript shell, role navigation, shared composer and accessible generative UI; preserve desktop and embed compatibility.
- [ ] Connect customer enquiry -> quote -> booking -> job -> invoice -> verified payment -> follow-up, including rejection, cancellation and human intervention.
- [ ] Connect worker schedule -> offline work pack -> evidence -> completion -> reconnect -> server receipt, including stale assignment, conflict and revocation cases.
- [ ] Connect owner briefing -> proposal -> approval -> canonical action -> receipt, including denied permissions and rejected actions.
- [ ] Validate builder publishing, knowledge isolation, provider-channel sandbox flows and unsupported-channel handling.
- [ ] Validate PWA install/update/logout, browser/device support, low connectivity, offline isolation, accessibility and recovery.
- [ ] Run real mounted positive/negative end-to-end tests, two-company isolation, migration/rollback where needed, exact-head CI and independent review. Record staging and activation separately.

No feature is complete merely because code exists, a mock responds or an archive was copied. Release only after the required verification and approval.

**Titan Zero: one business workspace, one conversational interface, many authorised experiences.**
