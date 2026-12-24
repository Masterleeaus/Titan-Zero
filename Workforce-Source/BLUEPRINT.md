# Blueprint: finishing the Assistant and the three MVP Agent Teams

> **Current architecture (19 December 2026):** [Cleaning-only Titan Zero](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern. One native company/data/runtime; independent Free Scheduling and technical MVP first, opt-in draft trials and approved cleaning Service DNA, paid Booking to Payment, staged cleaning packs and five-plugin suite; public API and advanced P3 last. No old app, industry, entitlement or deployment direction below authorizes current work.

Use [workforce architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/AI_WORKFORCE_ARCHITECTURE.md). L1 reactive workers/specialists, L2 suggestive managers, L3 automated supervisors, L4 predictive orchestrators; reporting rank does not grant autonomy or permissions. One runtime, scoped launch roles; no wholesale 146-agent activation. #1113 flagship, #1120 draft trials, #710/#1089 budgets, #931/#966/#920 assurance and owner grants. Preserve original donor bytes and inventory; adapt through native TypeScript and canonical commands.

This says how the sorted workforce source is used to finish the reactive Assistant (#474) and the Sales,
Operations and Finance Administration Agent Teams (#489), on the shared model connection (#710). It is a plan,
not a claim that anything is live. Check current main before editing; the native paths below were read from
main at `871943f`.

## Ground rules

1. **The app is TypeScript.** Nothing under `Workforce-Source/port/` is run, installed, autoloaded or
   imported. It is reference source. Port a contract or rule into the native module, write a test for it, and
   record the port in that module's port map (as `server/services/ai-runtime/PORT-MAP.md` does).
2. **Use the native runtime.** No second scheduler, runtime, queue or approval store. The donors describe
   ideas; `server/workforce/runtime`, `server/workforce/capabilities` and `server/services/ai-runtime` own
   execution.
3. **Owner decisions already made stand.** Teams do routine work alone and ask before money. Owner and
   managers approve. Each business sets an owner-only amount limit, default $1,000. Assistant and Agent Teams
   are paid-plan only. Model is gpt-6-luna with a $1 per business per day cap.
4. **Deterministic first.** Routine checks make zero model calls. The model is used only to draft words or to
   resolve real ambiguity, inside the daily budget. No continuous token loop.
5. **Nothing irreversible without a person.** Customer messages are staged drafts. Agents never move money,
   run pay, or send without approval.
6. Donor work goes through the Fabric tooling in `docs/FABRIC_DEVELOPMENT.md`, and each slice is claimed on
   its issue per `START_HERE.md`.

## What the kept files are

| Folder | Kind | Read it for |
| --- | --- | --- |
| `definitions/agent-architecture` | JSON | The 146-agent registry (orchestrator, manager, specialist, worker), capability bindings and the tier contract. Seed for role and authority names. |
| `definitions/workforce-rules` | JSON + notes | Frozen product definition, authority hierarchy and tenant isolation rules. The acceptance rules a team run must meet. |
| `definitions/workforce-catalogue` | JSON | 62 team definitions, 15 divisions, roles, 118 responsibilities, workflows for customer revenue, finance control and field scheduling, chain of command, delegation and signal-to-work rules. |
| `port/assistant/*` | PHP | Conversation, intent and slot resolution, clarification, persona, model routing and budget, delegated authority. |
| `port/teams/*` | PHP | Workforce runtime (proactive responsibilities, chain of command, review packets), command bus gates, finance calculations, ledger reconciliation, worker evidence. |
| `port/guardrails/*` | PHP | Output assurance and rule packs, trust events, signal schemas, handoff evidence. |

Full list with versions and reasons: `INVENTORY.md`.

## Map: open work to native home and donor

### Assistant (#474)

| Open item on #474 | Native home | Port from |
| --- | --- | --- |
| Authenticated conversation, draft, summarise and help path with permissioned read tools and durable conversation state | `server/intelligence/*` (`prepare-request.ts`, `read-catalogue.ts`, `resolve-fact.ts`), `server/services/ai-runtime/pipeline.ts` | `port/assistant/titan-ai-v1.5.4` conversation engine and service registry; `port/assistant/echo-assist-core4-pass3` assistant, persona and tool registry |
| Deterministic routing of read, calculation and template requests first (#736), evidence and decision results (#735), bounded fallback (#737) | `server/intelligence/exact-intent-match.ts`, `best-action.ts`, `context-cache.ts` | `port/assistant/interaction-engine-v10.12.0` intent, slot, clarification and capability routing engines |
| Company context, redaction, safe refusal, spend and token budgets, outage and missing key handling through #710 | `server/workforce/runtime/model-provider.ts`, `model-budget.mjs`, `redact.ts`, `server/services/ai-runtime/guardrail.ts`, `failover.ts` | `port/assistant/model-council-v1.0.0-rc.2` cost guard and routing; `port/guardrails/assurance-engine-v2.3.3` output checks |
| Clear conversation state on actor, company or role change; retention | `server/workforce/runtime/retention.ts`, `agent-memory.ts` | `port/assistant/titan-ai-core-v0.5.0` trusted principal and tenant actor contracts |

### Agent Teams (#489)

The seven MVP duties and their eleven tools are fixed in `server/workforce/capabilities/mvp-teams.ts`, and
every tool is now bound to its canonical table. What is left is running them end to end.

| Open item on #489 | Native home | Port from |
| --- | --- | --- |
| Event and objective driven duties: quote follow-up review (Sales), job exception and booking review (Operations), overdue and reconciliation review (Finance Administration) | `server/workforce/capabilities/proactive.ts`, `teams/{sales,operations,finance-admin}.ts`, `server/workforce/runtime/scheduler.ts` | `port/teams/workforce-runtime-v0.97.0` proactive responsibility and manager services; `definitions/workforce-catalogue` customer revenue, field scheduling and finance control workflows |
| Approval-bound execution, idempotency, stop and pause at dispatch, owner-only money threshold | `server/workforce/runtime/run.ts`, `idempotency.ts`, `always-approval.ts`, `capabilities/team-approval-*.ts`, `team-permissions.ts` | `port/teams/command-bus-v0.2.0-alpha.7` fail-closed approval, risk and autonomy gates; `port/assistant/autonomy-v1.8.3` delegated authority envelope and execution guard |
| Finance read and reconcile maths (no money movement) | `server/workforce/tools/canonical-finance-read-store.ts`, `read-handlers.ts` | `port/teams/financial-engine-v0.4.0`; `port/teams/ledger-v1.20.0-rc.5` reconciliation rules |
| Bind owner and admin Controls, Usage, approval and recovery stores; mount the screens | `server/workforce/runtime/controls-pg.ts`, `company-controls-routes.ts`, `metrics-routes.ts`, `recovery.ts`, client workforce pages | `port/assistant/autonomy-v1.8.3` dashboard and operations services (for what the screens should show) |
| Durable receipts and audit for each run | `server/workforce/runtime/completion-report.ts`, `action-journal-pg.ts`, `run-status-view.ts` | `port/teams/worker-evidence-step45`; `port/guardrails/trust-v2.1.0`; `port/guardrails/wisdom-engine-v0.3.2` |
| Signals that start a duty | native events (#196), `server/workforce/runtime/scheduler.ts` | `port/guardrails/signal-engine-v0.20.0-rc.8.4` signal schemas; `definitions/workforce-catalogue` signal-to-work automation |
| Drafts checked before approval | `server/services/ai-runtime/guardrail.ts`, `evaluator.ts` | `port/guardrails/assurance-engine-v2.3.3` rule packs (core, booking) |

## Build order

1. **Remove the zips and land this sort** (this PR). Main's Test check goes green.
2. **Model connection (#710):** merge the reasoning effort setting (PR #1055) after review, then confirm the
   gpt-6-luna provider, the $1 daily cap and the outage path with a fake provider test.
3. **Bind the stores (#489 item 105):** Controls, Usage, approval and recovery on PostgreSQL; pause and
   revoke checked at dispatch and after restart. Mount the Controls and Usage screens and the metrics route.
   Port only the gate ordering from the command bus.
4. **Run one duty end to end per team (#489 item 106):** quiet quote follow-up, new booking check, overdue
   reminders. Trigger, deterministic read, one bounded draft, approval, receipt. Then add the other four.
5. **Assistant path (#474 items 8, 26, 114):** deterministic read and calculation answers first, model only to
   phrase or clarify, conversation state cleared on actor or company change.
6. **Staging proof (#473):** for both, show tenant denial, role denial, approval refusal, owner-only
   threshold, budget exhaustion, model outage, repeated trigger dedupe, stop and restart, with zero
   unintended writes. Record evidence on #473.

## First build steps

1. Pull main after this PR merges and run `npm test` and `npm run check` to confirm green.
2. Read `definitions/workforce-catalogue/customer-revenue-operations-workflows.json`,
   `field-scheduling-resource-operations-workflows.json` and `finance-control-commercial-intelligence-workflows.json`, and list the steps that match the
   seven duties in `mvp-teams.ts`. Anything not in the duties list stays deferred.
3. Read the command bus gates (`port/teams/command-bus-v0.2.0-alpha.7`, `FailClosed*Gate.php`, `CommandBus.php`)
   and write down the gate order and refusal codes. Compare with `server/workforce/runtime/run.ts` and port
   only what is missing, with tests.
4. Claim #489 item 105 on the issue, bind the Controls store first, and mount the Controls screen.

## Gaps the sources do not cover

- No donor holds a Payroll Specialist or Refund Processor; both are post-MVP and agents never move money.
- The canonical PASS4 of the Echo Assist modules was not in the upload; PASS3 is the newest copy here.
- Messaging and inbox connectors (needed by Growth and Customer Service) were third-party based and are not
  kept. Those teams stay post-MVP (#615).
