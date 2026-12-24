# Titan Zero — WordPress acquisition and native product catalogue

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [commercial catalogue #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One cleaning-business operating system, native identity and PostgreSQL authority; Learn → Launch → Operate → Expand → Automate → Scale; three scoped portals and five delivery surfaces; 43 customer business roles; five pricing segments; independent zero-hosted Free WordPress plugin. Source inventory, dated evidence and legacy identifiers never authorize current product scope.

[WordPress suite specification](WORDPRESS_PLUGIN_SUITE.md) owns the five independent local-first acquisition tools. Scheduling & Enquiries Manager first (booking/enquiries/customers/Smart Tasks), Titan Quotes (indicative estimating), Titan Checklists (quality/evidence), Titan Money (manual billing/collection records), optional Titan Safety (reviewed methods/SDS). Native paid upgrades use one Titan Zero company, subscription, canonical writers, signed connector and AI ledger. No sibling plugin required, no duplicate CRM or advanced financial writer. Free remains provider-free; proposed Free limits require #707 policy and owner approval. Separate plugin and technical MVP readiness gates.

Five public segments: Free — Smart Tasks, Solo Operator, Small Team, Large Team, Multi-Location / Multi-Site. Assistant and Team are runtime capability labels, not subscriptions. Solo reactive/assistive; Small one selected Booking-to-Payment or Lead-to-Booked pack; Large all three core packs including Retention & Gap-Fill; Multi branch-aware orchestration subject to readiness. All paid segments include native quotes and invoices. Managed/BYOK require explicit monthly business budget and request caps, managed also approved internal ceiling. No included credits implied; Free zero hosted inference; no surprise charges. [Pricing strategy](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/pricing/titan-zero-five-tier-strategy.md) and #707 govern indicative prices and approval.

Exactly **43 customer business runtime roles**: 6 L4 lifecycle orchestrators (#1373), 9 L3 cross-stage managers (#1374), 15 L2 specialists (#1375), 13 L1 deterministic workers (#1376). The 15 internal platform identities (#1372) and 11 shared infrastructure identities (#1387) are outside the customer roster. The legacy 146-role / 900-capability / 2,932-binding source registry is migration evidence (#1377), not a launch roster. Service DNA is the shared dynamic technical advisor, not a 44th role. Sales, Operations and Finance are delivery slices, not a parallel department hierarchy. Finance & Cash Control and Governance & Safety have cross-stage vetoes. Assist → Suggest → Automate → Predict is earned independently of rank, plan and permissions; 20 independently verified distinct correct outcomes, at least 30 supervised days, explicit owner grant; regression revokes/pauses; outgoing transfers/refunds always require fresh exact owner approval.

Commercial claims require verified mounted capabilities, exact-head #473 staging and owner sign-off; no inferred launch dates or prices. Marketing titanzero.io, app titanzero.pro. Related #1121/#1014/#477/#1385. Earlier website-to-code census: [Original historical record at 2a4c02469a73](https://github.com/Masterleeaus/Titan-Zero/blob/2a4c02469a73970329986457193bc3b6a2a2e6f3/docs/PLUGIN_CATALOGUE.md); old prices, product names and pack mappings are historical only.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Titan Zero plugin catalogue: website against code (#489 task 1)

> **Current architecture (19 December 2026):** [Cleaning-only Titan Zero](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern. One native company/data/runtime; independent Free Scheduling and technical MVP first, opt-in draft trials and approved cleaning Service DNA, paid Booking to Payment, staged cleaning packs and five-plugin suite; public API and advanced P3 last. No old app, industry, entitlement or deployment direction below authorizes current work.

**Current portfolio:** [five-plugin suite](WORDPRESS_PLUGIN_SUITE.md). Scheduling & Enquiries Manager, Titan Quotes, Titan Checklists, Titan Money, optional Titan Safety. The nine legacy internal capability packs below are technical inventory, not products, price plans or acquisition plugins. Launch Sales/Operations/Finance only. Other packs remain candidates for cleaning workflows.

Checked on 14 December 2026 against the website source (`Masterleeaus/Titan-zero-website`, `plugins/index.html`, commit 49a192e) and this repository. A page or a pack file is not proof that something works. Every capability below stays planned until its handlers, permissions, tests and deployment are checked (#489 task 18).

Historical #489 mapping: nine internal capability packs that five shared Agent Teams use (Sales, Customer Service, Growth, Operations, Finance Administration). They are not nine separate AI teams. Each plugin is a planned plugin connection in `server/workforce/capabilities/connections/` that brings its pack. All packs and connections are `planned`. The guide is `docs/CAPABILITY_PACKS.md`.

Current #615: Titan Zero is the one cleaning-business app, and Sorted, Scheduled and Skilled become its modules, so each pack names the module that holds its records. The donor app stays the authority behind a module until its move is accepted. The website catalogue should market one platform at titanzero.pro (#615 workstream 9).

## Scheduling & Enquiries

- Website: "Available from support". AI Assistant A$29, Agent Team A$99 (standard workload).
- Owning repository: `Masterleeaus/Titan-Zero-Trades-Front-Desk`, plugin folder `titan-zero-scheduling-enquiries-manager`.
- Booking authority: the plugin when standalone; the scheduling module (Scheduled until its move is accepted) when connected (#489 task 4, #615).
- Pack `scheduling-enquiries`, records in the scheduling module (from Scheduled). Assistant `front-desk-enquiry-reception`. Front Desk keeps its five roles as workflows, not a sixth team: reception, the supervisor (now a workflow router) and callback follow-up on Customer Service, the booking coordinator on Operations, quote intake on Sales.
- Still needed before it can be switched on: the Front Desk contract serving `assistant.turn` and `agent.run`, and a handler for `booking_requests.create` (#364, #477).

## Workspace & Customers

- Website: planned. A$19 and A$79 (light).
- Owning repository: not named on the website.
- Pack `workspace-customers`, records in the business management module (from Sorted). Assistant `customer-data-hygiene`. New customer onboarding on Sales; data hygiene, complaint triage and warranty callbacks on Customer Service. Merges always need review.

## Quotes & Pricing

- Website: planned. A$29 and A$99 (standard).
- Owning repository: not named on the website.
- Pack `quotes-pricing`, records in the business management module (from Sorted). Assistant `trades-quote-drafting-assist`. Quote intake, drafting and follow-up on Sales; Finance Administration is a primary team for pricing checks. Agents never set a price.

## Invoices & Payments

- Website: planned. A$29 and A$99 (standard).
- Owning repository: not named on the website.
- Pack `invoices-payments`, records in the business management module (from Sorted). Assistant `payment-reconciliation-check`. All five roles on Finance Administration. Reminders, refunds and payment plans always wait for the owner.

## Jobs & Operations

- Website: planned. A$29 and A$99 (standard).
- Job authority: Sorted until its move into Supercharged is accepted (#489 task 7, #615).
- Pack `jobs-operations`, records in the business management module (from Sorted). Assistant `trades-job-notes-summariser`. All six roles on Operations.

## Marketing & Promotions

- Website: planned. A$39 and A$129 (heavy).
- Pack `marketing-promotions`. Assistant `review-monitor`. All four roles on Growth. Every send waits for approval.

## Social Media Manager

- Website: planned. A$39 and A$129 (heavy).
- Pack `social-media` exists on Growth with no roles yet. There are no social roles, tools or connector in this repository, and the website must not claim one (#489 task 9).

## Teams & Payroll

- Website: planned. A$19 and A$79 (light).
- Pack `teams-payroll`, records in the business management module (from Sorted). Assistant `staff-roster-suggestions`. Roster suggestions and licence expiry tracking on Operations; timesheet check on Finance Administration. No payroll submission.

## Finance Manager

- Website: planned. A$29 and A$99 (standard).
- Pack `finance`, records in the business management module (from Sorted). Assistant `weekly-business-report`. Weekly report, supplier bill check and stock reorder suggestions on Finance Administration. No accounting writes.

## Open questions for the owner

- Which repository owns each of the eight planned plugins.
- The WordPress slug for each planned plugin. The connections assume `titan-zero-<pack-id>-manager`.
- Whether Social Media Manager should stay on the website before a social connector exists.
