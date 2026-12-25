# Titan Zero — capability domains and commercial Workflow Packs

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [commercial catalogue #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One cleaning-business operating system, native identity and PostgreSQL authority; Learn → Launch → Operate → Expand → Automate → Scale; three scoped portals and five delivery surfaces; 43 customer business roles; five pricing segments; independent zero-hosted Free WordPress plugin. Source inventory, dated evidence and legacy identifiers never authorize current product scope.

Exactly **43 customer business runtime roles**: 6 L4 lifecycle orchestrators (#1373), 9 L3 cross-stage managers (#1374), 15 L2 specialists (#1375), 13 L1 deterministic workers (#1376). The 15 internal platform identities (#1372) and 11 shared infrastructure identities (#1387) are outside the customer roster. The legacy 146-role / 900-capability / 2,932-binding source registry is migration evidence (#1377), not a launch roster. Service DNA is the shared dynamic technical advisor, not a 44th role. Sales, Operations and Finance are delivery slices, not a parallel department hierarchy. Finance & Cash Control and Governance & Safety have cross-stage vetoes. Assist → Suggest → Automate → Predict is earned independently of rank, plan and permissions; 20 independently verified distinct correct outcomes, at least 30 supervised days, explicit owner grant; regression revokes/pauses; outgoing transfers/refunds always require fresh exact owner approval.

Five public segments: Free — Smart Tasks, Solo Operator, Small Team, Large Team, Multi-Location / Multi-Site. Assistant and Team are runtime capability labels, not subscriptions. Solo reactive/assistive; Small one selected Booking-to-Payment or Lead-to-Booked pack; Large all three core packs including Retention & Gap-Fill; Multi branch-aware orchestration subject to readiness. All paid segments include native quotes and invoices. Managed/BYOK require explicit monthly business budget and request caps, managed also approved internal ceiling. No included credits implied; Free zero hosted inference; no surprise charges. [Pricing strategy](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/pricing/titan-zero-five-tier-strategy.md) and #707 govern indicative prices and approval.

## Native capability registry
Internal skill/tool bundles are implementation inventory, distinct from the three commercial Workflow Packs. Reuse existing typed handlers, module authority and capability/connection records in `server/workforce/capabilities/` and the role catalogue; reconcile each legacy mapping under #1377, #735 and #1385. Map only approved cleaning workflows to bounded micro-teams; unrelated stages remain dormant. A connector or pack never creates a second runtime, writer, subscription, permission store or entitlement. One company, shared scheduler and ledger; signed site grants #477/#1014. Record provenance, versioned trigger/dependencies, scope, allowed actions, consent, approval, cost/ROI, pause/revoke and receipt. Verify exact-head mounted and negative authority tests; no source-presence claim.

Six lifecycle stages: Learn, Launch, Operate, Expand, Automate, Scale. Established businesses can fast-track into Operate and activate entitled Workflow Packs; Expand and Automate may run in parallel subject to gates #1378–#1384, automatic regression and circuit breakers. Three permission-scoped portals (Business, Field, Customer), five surfaces (desktop/tablet Cockpit, role PWA, decision-typed Swipe/Activity Feed, Omnichannel Inbox, verified Messaging Bots); shared proposals, canonical records and receipts. Academy has 23 owner-approved course tracks and 759 packaged lesson records (#1321); approval is not proof of operational safety, competence or dispatch authorization. The historical Skilled assessment and domain inventory remains provenance, not a release certification. #1118 governs separately reviewed Service DNA for enabled pilot capabilities; the full compiled graph and six operational consumers remain incremental and are not implied by lesson publication. Standalone handyman and general property-maintenance tracks are excluded; approved shared lesson scope remains separately attested.

## Historical implementation evidence
[Original historical record at 2a4c02469a73](https://github.com/Masterleeaus/Titan-Zero/blob/2a4c02469a73970329986457193bc3b6a2a2e6f3/docs/CAPABILITY_PACKS.md). Earlier team and pack identifiers are compatibility/provenance only, not the target hierarchy.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# The AI workforce: give any plugin or app an Assistant or the Agent Teams

> **Current scope (19 December 2026):** [Cleaning-only product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern. Independent Free Scheduling and technical MVP first; draft trials/cleaning Service DNA, paid Booking to Payment, then cleaning packs and staged plugins; external API and advanced P3 last. Technical evidence and historical names below do not authorize superseded products.

Titan Zero has one AI workforce per company, shared by every plugin and app that company connects (#489). It has three parts. Launch only Sales, Operations and Finance Administration for cleaning; role catalogue supports L1 reactive, L2 suggestive, L3 automated, L4 predictive without automatic authority.

- **Five Agent Teams**: Sales, Customer Service, Growth, Operations and Finance Administration. Each team has one team lead who receives the team's work and passes it to the right specialist. A company has each team at most once, however many plugins it connects.
- **Nine capability packs**: Workspace & Customers, Scheduling & Enquiries, Quotes & Pricing, Invoices & Payments, Jobs & Operations, Marketing & Promotions, Social Media, Teams & Payroll, and Finance. A pack is a set of skills. It names which catalogue roles do that kind of work, which team each role sits on, and the routine checks (duties) they run. A pack is not a team of its own.
- **Plugin connections**: a WordPress plugin, an app or a connector, and the packs it brings. This is what a company switches on.

When a company switches a connection on, it picks a mode:

- **Assistant**: the packs' Assistants answer people inside the plugin or app. They never act on their own and run at most at "suggest" autonomy.
- **Agent Teams**: the Assistants plus every team the packs give work to (or only the teams the company picks). Specialists join their team, the team lead can delegate to them, and their duties start running. A second plugin that uses the same team adds its specialists to that team. It does not make a new one.

Smart Tasks (#613) are the third mode on the same runtime: fixed automations that call AI only when needed. They are not built yet.

Roles still decide what each agent may do: its tools, risk levels, autonomy and guardrails. Packs, teams and connections cannot add a tool, a prompt, a price or company data.

## Connect a new plugin or app

One command, naming the packs the plugin brings:

```
node scripts/new-plugin-connection.mjs woocommerce --target wordpress:woocommerce \
  --capabilities invoices-payments,workspace-customers
```

Targets:

- `wordpress:<plugin-slug>` for any WordPress plugin.
- `wordpress:<plugin-slug>:tzfd` for a plugin that talks to Supercharged over the Front Desk AI contract (`tzfd-ai/1`).
- `app:<app-id>` for any app, for example `app:jobber`.
- `connector:<connector-id>` for a connector, for example `connector:jobber`.

When none of the nine packs covers the plugin's work, make a new pack in the same command and name the team that does it:

```
node scripts/new-plugin-connection.mjs pool-care --target app:pool-care \
  --new-capability pool-servicing --team operations
```

This also writes one safe starter role, `pool-servicing-specialist`. It answers as the pack's Assistant, sits on the named team, and has one daily check. It only reads a customer record and raises staff tasks, and sends nothing.

Other options: `--name`, `--description`, `--record-owner platform|business-management|scheduling|workforce-capability` (with `--new-capability`), `--dry-run`.

Then run:

```
node --test --experimental-transform-types tests/workforce/capability-packs.test.mjs tests/workforce/role-hygiene.test.mjs
```

## What the files hold

Packs are in `server/workforce/capabilities/packs/`, teams in `teams/`, connections in `connections/`. See `packs/scheduling-enquiries.ts` and `connections/front-desk.ts` for full examples.

A pack:

- `id`, `version`, `name`, `description`.
- `recordOwner`: the Supercharged module that owns its records: `platform` (communications, marketing, AI work), `business-management` (customers, quotes, jobs, invoices, staff; from Sorted), `scheduling` (bookings and calendars; from Scheduled) or `workforce-capability` (training and verified competencies; from Skilled). Until a donor's migration is accepted, the donor stays the authority behind that module.
- `primaryTeams`: the teams that use it, from the #489 mapping.
- `workload`: light, standard or heavy, matching the website price bands.
- `releaseState`: `planned` (shown, cannot be switched on) or `available`.
- `assistant.roleId`: optional. The role that answers as the Assistant.
- `roles`: each with `roleId`, `teams` (within `primaryTeams`) and optional `duties`.

A team: `id` (one of the five), `name`, `description`, `coordinator` (its lead role) and optional `limits`: `maxRunsPerDay` (default 24, at most 200) and `runBudget` per run.

A connection: `id`, `name`, `description`, `target`, `capabilities` (pack ids) and `releaseState`.

A duty has an `id`, a `trigger` and a `task`:

- Schedule: `{ type: 'schedule', every: '1d', at: '09:00' }`. `every` is hours or days (`2h`, `1d`), never faster than once an hour, so the workforce stays cheap to run. `at` is the company's local time and only works with whole days.
- Event: `{ type: 'event', event: 'booking.created' }`. Events come from `server/connectors/bridge/events.ts`. Today only `booking.created` and `message.received` are raised.
- `task`: one or two plain sentences, 10 to 300 characters, with no addresses, numbers, links or keys.
- `tools`: optional, and each must be one of that role's own tools.

## The safety rules the checks enforce

- Every role named must exist in the catalogue. A team lead cannot also be a pack specialist.
- The catalogue must have exactly the five teams.
- Team leads delegate only inside their own team. When work belongs to another team, the lead raises a staff task.
- A pack can only be switched on (`available`) when every tool it uses has a real handler and every event it waits on is raised. A connection can only be `available` when all its packs are.
- Switching a connection on for a company also needs the plugin, app or connector to be connected for that company (for a WordPress site: paired). If that check is not supplied, the answer is no.
- Each team has its own daily run cap. Duties only queue runs. Starting a run, calling tools and asking for owner approval stay with the run engine and the approval ladder, so a duty can never skip an approval. Money, customer sends and deletes always wait for the owner.

## How it fits together (for developers)

- `server/workforce/capabilities/types.ts`: the format, the five team ids and the record owners.
- `validate.ts`: `validateCapabilityPack`, `validateFunctionalTeam`, `validatePluginConnection`, `validateWorkforceCatalogue` and `packReadiness`.
- `registry.ts`: list packs, teams and connections, find connections for a target, validate the catalogue.
- `assign.ts`: `planAssignment` checks everything and returns the agents and teams to add; `applyAssignment` puts them on the company roster through `AgentRosterPort` (`server/workforce/roster.ts`). Agent ids are `assistant--<role>` and `<team>--<role>`, so a second plugin reuses agents that already exist.
- `proactive.ts`: `buildAssignedTeams` builds each team with its lead able to reach its specialists; `createProactiveRunner` turns duties into recurring jobs for `runtime/scheduler.ts` and an event dispatcher, with a daily cap per team. Each duty run is a one-member team led by that duty's role.
- `context.ts` and `tool-status.ts`: build the real context from the catalogue, the bridge events, the Front Desk contract and the tool handlers.

## What is not wired yet

- No HTTP route or settings page switches a connection on. The functions are ready for one.
- Runs are queued but not executed, because the workforce has no model step yet (`runtime/compose.ts`).
- The Front Desk contract lists `assistant.turn` and `agent.run`, but only `faq.answer` and `faq.embed_query` are served today.
- Every shipped pack and connection is `planned`. The Social Media pack has no roles: it needs a social connector and roles first.
- Smart Tasks (#613).
