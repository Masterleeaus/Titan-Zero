# Port notes for the 15 engines

Nothing under `port/` runs in the app (see `../BLUEPRINT.md`, rule 1). These notes say, for each engine, what
the app already does natively, what is worth taking, where it would live and which lane wires it.

Status:

- **Ported**: a TypeScript module with tests is in the app. Wiring is still the owning lane's job.
- **Compared**: the donor was read against the native code and the gaps are written down.
- **Surveyed**: classes listed and a likely target named. Not compared line by line yet.

Lanes: **Assistant** (#474), **Teams** (#489), **Smart Tasks** (#613), **Model** (#710, part of the
Assistant lane). Native files named below belong to those lanes; this porting slice only adds new files.

## Ported in this slice

| Donor | What was taken | New module | Tests | Wiring (owner) |
| --- | --- | --- | --- | --- |
| `teams/workforce-runtime-v0.97.0` `ProactiveResponsibilityService::nextOccurrence` | Next run of a duty in the company's own time zone (hourly, daily, weekdays, weekly, monthly), correct across daylight saving | `server/workforce/runtime/local-schedule.ts` | `tests/workforce/local-schedule.test.mjs` (8) | `capabilities/proactive.ts` and `runtime/scheduler.ts` (Teams). Today `firstRunAt` uses a fixed UTC offset and fixed repeat intervals, so a 9am Melbourne duty moves to 8am or 10am when daylight saving changes. |
| `guardrails/assurance-engine-v2.3.3` `DeterministicValidationPipeline`, `StructuredResponseValidator`, the 9 rule packs | Plain rule checks on a draft's facts: amounts not negative, percentages 0 to 100, start not after end, external declarative rules (required, non_negative, range, equals, in, date_order), structured answer schema and claims backed by evidence | `server/workforce/runtime/draft-checks.ts` | `tests/workforce/draft-checks.test.mjs` (11) | Before a team's draft goes to approval, in `runtime/run.ts` or `tool-registry.ts` (Teams), and in the Assistant's draft path through `services/ai-runtime/guardrail.ts` or `evaluator.ts` (Assistant). Native `guardrail.ts` only screens blocked terms. |
| `assistant/model-council-v1.0.0-rc.2` `ProviderCircuitBreaker` | Skip a provider for a cooldown after repeated failures, probe after the cooldown, clear on success | `server/workforce/runtime/provider-circuit.ts` | `tests/workforce/provider-circuit.test.mjs` (6) | `runtime/model-provider.ts` or `services/ai-runtime/failover.ts` (Model). Native failover moves to the next provider per call but forgets the outage, so each new request waits on the dead provider first. |

## Engine by engine

### Teams

| Engine | Native today | Worth taking | Native target | Owner | Status |
| --- | --- | --- | --- | --- | --- |
| `command-bus-v0.2.0-alpha.7` | `runtime/run.ts` `attempt()` and `tool-registry.ts` `invoke()` already cover budget, stop, pause, version, unresolved writes, schema, authority tier, policy, money gate, freshness, approval bound to tool and params hash with expiry and single use, idempotency and audit | Two gates native lacks: a params size cap before dispatch, and a company-wide or server-wide stop that refuses all agent work at dispatch (donor's kill switch) | `runtime/run.ts`, `tool-registry.ts`, `controls.ts` | Teams | Compared |
| `workforce-runtime-v0.97.0` | Duties, scheduler, chain of command and review packets exist natively for the 3 MVP teams | Local time schedules (ported). Next: `ChainOfCommandService` escalation order and `ExpireOverdueProcessingStagesCommand` (stale step expiry) once duties run end to end | `capabilities/proactive.ts`, `runtime/scheduler.ts`, `runtime/recovery.ts` | Teams | Part ported |
| `financial-engine-v0.4.0` | Exact quote maths already native: `modules/business/multiline-money.mjs` (#876: line and quote discounts, exclusive tax, half-up rounding, integer cents) and `quote-create-store.mjs` `quoteAmounts`. Agent quote drafts (`estimates.create`) now take a tax rate and use `quoteAmounts` instead of a model-supplied tax amount | Nothing for MVP. Margin, job costing and break even need cost data (labour and material costs) the app does not store yet; port them when cost capture exists. Porting the donor's quote and tax engines would duplicate #876 | `modules/business/*` | Teams | Compared; tax rule wired into `estimates.create` |
| `ledger-v1.20.0-rc.5` | `canonical-finance-read-store.ts` reads invoices and payments; no reconciliation | Bank reconciliation matching rules, statement duplicate policy, Australian GST treatment catalogue. Read and suggest only; agents never post entries | `server/workforce/tools/` finance read path | Teams | Surveyed |
| `worker-evidence-step45` | `completion-report.ts`, `action-journal-pg.ts` | Only 5 files: evidence record shape for a finished step. Compare field names with the completion report | `runtime/completion-report.ts` | Teams | Surveyed |

### Assistant

| Engine | Native today | Worth taking | Native target | Owner | Status |
| --- | --- | --- | --- | --- | --- |
| `model-council-v1.0.0-rc.2` | `model-provider.ts`, `model-budget.mjs`, `failover.ts` | Circuit breaker (ported). Billing reservation record looks like the native budget reservation; compare before porting anything. Multi-model quorum and contradiction resolution are post-MVP | `model-provider.ts`, `failover.ts` | Model | Part ported |
| `interaction-engine-v10.12.0` | `intelligence/exact-intent-match.ts`, `best-action.ts`, `context-cache.ts` | Intent and slot resolution and the clarification question order, for read and calculation answers first (#736, #737). Most of the 476 files (analogy, abstraction, analytics engines) are not needed | `server/intelligence/*` | Assistant | Surveyed |
| `titan-ai-v1.5.4` | `intelligence/prepare-request.ts`, `read-catalogue.ts`; team tools | Conversation engine and action receipt record. The many single-purpose agents (accept quote, assign cleaner) map to team tools that exist natively | `server/intelligence/*`, `ai-runtime/pipeline.ts` | Assistant | Surveyed |
| `titan-ai-core-v0.5.0` | `retention.ts`, `agent-memory.ts`, actor context in routes | Trusted actor and authority context, canonical plan hash. Use to check that conversation state is cleared on actor, company or role change | `runtime/retention.ts`, `agent-memory.ts` | Assistant | Surveyed |
| `echo-assist-core4-pass3` | `ai-runtime/*` providers and pipeline | Persona and tool registry ideas only. Provider generators duplicate native providers | `ai-runtime/pipeline.ts` | Assistant | Surveyed |
| `autonomy-v1.8.3` | `team-permissions.ts`, `always-approval.ts`, Controls and Usage screens | Autonomy levels and grant service, for what the Controls screen shows. Native already enforces the owner-only money limit | client workforce pages, `controls.ts` | Teams | Surveyed |

### Guardrails

| Engine | Native today | Worth taking | Native target | Owner | Status |
| --- | --- | --- | --- | --- | --- |
| `assurance-engine-v2.3.3` | `guardrail.ts` blocked terms, `evaluator.ts` | Deterministic rule packs (ported). Adversarial challenge and calibration call a model and are post-MVP | `guardrail.ts`, `evaluator.ts`, `run.ts` | Teams and Assistant | Part ported |
| `signal-engine-v0.20.0-rc.8.4` | native events (#196), `scheduler.ts` | Event type registry shape and the anomaly threshold rules, so a duty starts from a typed signal | `runtime/scheduler.ts`, events module | Teams | Surveyed |
| `trust-v2.1.0` | `completion-report.ts`, job timeline in field modules | Evidence readiness and sign-off states for a job's proof of work | `runtime/completion-report.ts` | Teams | Surveyed |
| `wisdom-engine-v0.3.2` | none | Outcome records: check later whether a finished duty had the effect it claimed (a reminder led to payment). Post-MVP | new module | Teams | Surveyed |

## Not taken

Admin controllers, navigation contributions, certify and diagnose commands, Laravel providers and the PHP
provider adapters stay as reference only. The app has its own routes, admin screens and model providers.
