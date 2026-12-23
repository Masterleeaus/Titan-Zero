# Titan Zero — unified intelligence architecture

> **Current scope (23 December 2026):** [Product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern: Learn → Launch → Operate → Expand → Automate → Scale. Technical MVP and independent Free release remain separate from the commercial learning/launch/expansion pilot. Historical evidence is not release certification.

Roadmap #615; implementation #735 and #737, deferred #738; existing owners #613/#733/#474/#489/#710/#196; release #473. One Titan Zero application at titanzero.pro; titanzero.io public site. Both donor engines owner-authored and authorised for adaptation; preserve applicable third-party notices. Decision Engine MIT at reviewed pin; Interaction Engine proprietary at reviewed pin. No second identity, database authority, scheduler, tool registry or AI provider layer. Optional governed donor runtimes follow #851/#864; native MVP must operate without them.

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

## Shared reasoning roles
Zero constructs; Infinity adversarially tests assumptions and produces an alternative; Unity receives both complete proposals and synthesises a third path. Variation creates viable options; measured outcomes calibrate learning. These capabilities are selectively routed within native departmental teams; no additional provider runtime, agent swarm or compulsory model calls. Free is deterministic local only. Paid customer-funded BYOK, with managed funding only if separately approved, mandatory owner-configured monthly company budgets for both funding modes, per-request caps and separate logical quotas #707/#1089; managed AI additionally requires an approved internal ceiling, with no fixed included provider-cost allowance approved, explicit approvals, cost/receipt controls and graceful no-provider operation. See [final architecture](FINAL_PRODUCT_ARCHITECTURE.md).

## Earned autonomy and transfer approvals (#931/#966/#927)

Twenty independently verified distinct correct outcomes and 30 supervised days per company/domain/action/risk are review evidence only; neither creates eligibility or permission by itself. Before issuing any scoped grant, require the authoritative persisted supervision interval (start, current status, continuity/interruptions and policy revision), independently verified evidence for the exact scope, current effect classification, current owner approval, and current revocation/expiry checks. A projection is advisory until these authorities exist. Regression, changed scope or uncertain classification fails closed. AI outputs that need site viewing or staff confirmation remain qualified. Every outgoing business-money transfer still needs fresh authenticated owner approval of the exact transaction at dispatch; no autonomy tier, standing approval or lower threshold bypasses that check.

## Design and selection
1. Structured UI/event -> trusted tenant/actor -> canonical facts and revision -> deterministic resolver -> only if needed, evidence/options/objective/preference/constraint evaluation -> recommendation or abstain -> fresh native capability/permission/consent/approval checks -> canonical transaction -> receipt and verified outcome.
2. Unstructured request -> exact/alias intent and typed slots -> missing essential question or minimal redacted model fallback (#710) -> strict typed proposal -> same validation and execution path. No direct model invocation for known structured workflows; no agent loops that use tokens to discover already-known facts.
3. Decision Engine is a recommendation library, not authorization or mutation authority. Existing domain invariants, RLS, transactional locks, event receipts and policy remain final. Use typed adapter (new server/intelligence boundary) and existing workforce compose/registry ports; no duplicated domain CRUD.
4. Interaction Engine patterns are adapted into TypeScript. QuestionResolver uses registered resolver then cache, knowledge, computation, context; improve precedence to explicit confirmed input then fresh canonical fact, approved defaults and safe calculation. Missing consequential data is asked, not guessed. No hidden profiling, invented confidence, unsafe expressions, inherited property traversal or arbitrary regex. Review source tests and security at integration.
5. Onboarding #733: goal-led startup/operate/expand routing, max 2–3 business screens after auth, industry defaults, canonical service/calendar/company setup, explicit financial/consent choices, usable workspace; no fake business data or mandatory model key. Use versioned deterministic starter plans, idempotent provisioning and preserve owner overrides.
6. Smart Tasks #613: business outcome cards with toggles, inline fields and bottom free-text request; no visual graph in MVP. Each step has typed inputs, canonical effect key, dependency availability, risk and approval. Shared effect dedupe across task versions; run version frozen. Resume a failed step without repeating invoice or timesheet. Job completion is verified parent-job transition, not merely visit completion. Missing timesheet authority stays disabled.
7. Agent Teams #489 consume objective, event, priority, constraint and eligible actions deterministically; Assistant #474 resolves routine questions/read/calculation locally and mentors owners using approved Academy/Service DNA revisions. Expansion recommendations are evidence-bound proposals, never service activation or credential grants. A model interprets ambiguous input or drafts language within #710 limits. #196 supplies reliable events; #738 later introduces scoped change-driven watches, verified outcomes and shadow improvement, not continuous polling or autonomous policy edits.

## Alternatives rejected
- Wholesale import all 101 engines: incompatible PHP dependencies, duplicate authorities, fixed metrics and no-op methods; high integration risk.
- LLM-first agent loops: unnecessary latency/cost and probabilistic decisions for deterministic business rules.
- Build everything from scratch: wastes owner-authored reusable algorithms and schema patterns.
- Separate microservices: unnecessary deployment/tenancy burden for MVP. Selective typed adapters within existing app chosen.

## Source inventory and maturity
Planning scan pinned Decision Engine [14a0470](https://github.com/Masterleeaus/decision-engine/tree/14a0470b9fbc480236eddd46c1aacaa854d74fd4), 21 engine stages (22 runtime files because step 26 includes watch and workflow). Interaction Engine [b05f4fd](https://github.com/Masterleeaus/Interaction-engine/tree/b05f4fda4e80771bb7308935cf25d0a69a4b7e08), 80 implementation files across eight groups. Reviewed implementation method signatures/representative return and persistence paths for all; detailed behavioral review of selected resolver, wizard, constraints, best-action, action handoff and job completion schema. Not a line-by-line security audit or executed test certification. Donor test suites must be rerun at selected pinned integration. README historical synthetic authority evaluations 260 cases / 31 cases are not host readiness. Interaction audit identifies six known no-op methods; inspection also found fixed financial/monitoring metrics. No engine marked integrated/production-ready from this inventory.

### Decision Engine (paths engines/NN-*/runtime)
| Source | Observed behavior | Disposition / owner |
|---|---|---|
| 10 Observation | rule-based observations from source context | Adapt canonical record projections; #735 |
| 11 Evidence extraction | evidence freshness and extraction | Adapt typed provenance; #735 |
| 12 Entity normalization | group/merge source identifiers | Adapt suggestions only, canonical CRM owns merge; #735 |
| 13 Context enrichment | provider facts with freshness | Adapt bounded context; #735 |
| 14 Option discovery | provider candidates, normalization and deduplication | Reuse for eligible choices; #735 |
| 15 Objective model | objective weights and conflicts | Reuse team objectives; #735/#489 |
| 16 Constraint engine | hard/soft constraints, company boundary | Reuse after own-path/regex and schema hardening; #735 |
| 17 Preference model | company/actor preference composition | Reuse explicit preferences; #735 |
| 18 Comparison | normalize dimensions, weights and measurements | Reuse with finite units and missing data; #735 |
| 19 Outcome prediction | canonical forecast records and sets, not proven forecasting model | Defer real forecast evaluation; #738 |
| 20 Ranking | weighted score, confidence/coverage/sensitivity | Reuse eligible options only; #735 |
| 21 Best action | recommend or abstain on thresholds | Reuse; no authorization; #735 |
| 22 Explanation | factor contributions and uncertainty | Reuse plain-language grounded explanations; #735 |
| 23 Confidence | calibration profile transformation | Defer empirical calibration; no heuristic certainty; #738 |
| 24 Decision history | revision hash chain | Adapt native audit/receipts; #738 |
| 25 Learning loop | verified outcome statistics and confidence revisions | Defer; #738 |
| 26 Decision workflow/watch | artifact orchestration and change evaluation (two runtime files) | Adapt selected composition, defer watches; #735/#738 |
| 27 Action handoff | fresh capability/constraint/tenant gate; undispatched request | Adapt to existing policy/registry; #735 |
| 28 Provider telemetry | capture call reliability | Reuse pattern only; existing #710/#737 own receipts |
| 29 Signal router | match scoped change signals to watches | Defer; reuse #196 events; #738 |
| 30 Watch lifecycle | plan/run lifecycle commands | Defer; native scheduling #738 |

### Interaction Engine — AIInfrastructure
Paths: src/Engines/AIInfrastructure/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Embedding | deterministic vector | Defer; validate retrieval quality #48 |
| Evaluation | lexical overlap scoring | Pattern only; golden outcome corpus #737 |
| FunctionCalling | registered callbacks | Consolidate into existing tool registry #735 |
| Guardrail | input validation callbacks | Adapt checks into native policy #735 |
| ModelSelection | static model selection/fallback | Exclude hardcoded model, use #710 |
| Prompt | template construction | Adapt bounded context #735 |
| PromptOptimization | string optimisation/heuristic score | Defer measurable improvement #737 |
| Retrieval | keyword ranking | Adapt exact/alias lookup #735 |
| ToolCalling | registered callbacks | Consolidate registry #735 |
| VectorSearch | cosine index/search | Defer #48 |

### Interaction Engine — BusinessIntelligence
Paths: src/Engines/BusinessIntelligence/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Analytics | event trend queries | Adapt only scoped real metrics #721 |
| Audit | database log keyword query | Keep native audit; reject unscoped donor reads #735 |
| Automation | records schedules; trigger no-op | Exclude execution; #613 authoritative |
| BusinessBuilder | vertical defaults/customisation; launch no-op | Adapt profile pattern #733; no fake launch |
| CRMIntelligence | activity counts and days-based churn heuristic | Adapt exact counts/dedup suggestions; defer churn #738 |
| Compliance | rule checks/violation list | Adapt proven domain predicates #735; no legal claims |
| Dispatch | in-memory task records | Keep canonical availability and assignments #630 |
| FinancialInsight | fixed forecast/cash flow/margins | Exclude constants; use native invoice facts #684 |
| Monitoring | fixed uptime/resource metrics | Exclude constants; native telemetry #737 |
| Operations | heuristic improvements/fixed metrics | Defer evidence-driven recommendations #738 |

### Interaction Engine — Cognitive
Paths: src/Engines/Cognitive/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Abstraction | common/variable fields | Defer pattern mining #738 |
| Analogy | token similarity/mapping | Defer quality benchmark #738 |
| CognitiveOrchestrator | dependency getters | Exclude duplicate orchestrator; native compose #710 |
| Concept | in-memory concept relations | Defer #48 |
| Creativity | lens/template combinations | Defer optional draft assistance #474 |
| Explainability | reason/context text | Consolidate Decision explanation #735 |
| Inference | context/default lookup and weighted estimate | Adapt verified answer resolution #735; no guessed facts |
| Reasoning | rule derivation/frequency hypotheses | Adapt bounded rule matching #735; confidence not calibrated |
| Reflection | feedback evaluation | Defer verified outcome learning #738 |
| Semantic | keyword intent/embedding | Adapt narrow intent with abstain #735 |

### Interaction Engine — Executive
Paths: src/Engines/Executive/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Decision | weighted ranking | Consolidate Decision Engine #735 |
| Escalation | in-memory escalation records | Adapt native task escalation #613 |
| Executive | focus/interrupt/prioritize | Consolidate existing team runtime #489 |
| Goal | goal/milestone progress | Adapt native objective tracking #489 |
| Governance | database audit queries | Keep native audit and permissions #735 |
| Opportunity | identify/prioritize tracked options | Defer evidence-driven recommendations #738 |
| Policy | callback predicates | Adapt native policy; never duplicate authority #735 |
| Priority | rank tasks | Adapt deterministic team prioritisation #489 |
| Risk | heuristic risk scores | Use explicit native risk tiers #735; defer calibration |
| StrategicPlanning | in-memory strategy records | Defer #738 |

### Interaction Engine — HumanInteraction
Paths: src/Engines/HumanInteraction/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Clarification | missing field questions | Adapt #735 |
| Conversation | basic canned processing/history | Keep native Assistant store #474 |
| Dialogue | basic state/default response | Adapt conditional state only #735 |
| Emotion | lexicon distribution | Exclude inferred emotional authority/profile |
| Empathy | lexicon-based response | Defer optional language aid; no profiling |
| Intent | keyword intent/confidence | Adapt bounded aliases/slot matching with abstention #735 |
| Personality | heuristic user profiles | Exclude profiling; explicit preferences only |
| ResponseGeneration | deterministic response templates | Adapt #735 |
| Sentiment | lexicon polarity | Defer complaint triage validation #720 |
| Trust | cached trust score | Exclude authority based on trust score |

### Interaction Engine — Learning
Paths: src/Engines/Learning/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| BehaviourLearning | action frequencies/transitions | Defer opt-in scoped verified learning #738 |
| Feedback | in-memory feedback statistics | Adapt explicit feedback later #738 |
| Generalization | common rules/validation | Defer shadow evaluation #738 |
| Learning | model data; retrain no-op | Exclude claimed retraining |
| PatternRecognition | frequency/features grouping | Adapt narrow deterministic dedup; advanced #738 |
| Prediction | mean/mode/default heuristics | Exclude as production forecast; #738 evaluation |
| PreferenceLearning | database preference read/write | Adapt explicit scoped preferences #735 |
| Recommendation | similarity/trending | Consolidate Decision ranking #735; defer learned ranking |
| ReinforcementLearning | epsilon-greedy Q values | Exclude live exploration on business mutations |
| Similarity | cosine/Jaccard/lexical overlap | Adapt dedup suggestion and intent matching #735 |

### Interaction Engine — Memory
Paths: src/Engines/Memory/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| Context | cached user context | Adapt company+actor+revision scoped context #735 |
| EpisodicMemory | DB storage/recall; consolidate no-op | Keep native retention/store #474; defer |
| Forgetting | decay/retention curve | Adapt explicit policy only; native retention |
| KnowledgeExtraction | regex facts/relations | Defer unstructured extraction #48 |
| KnowledgeGraph | in-memory graph traversal | Defer #48 |
| MemoryConsolidation | pending queue and summary | Defer real evidence evaluation #738 |
| Memory | delegation to memory backends | Exclude duplicate store |
| ProceduralMemory | in-memory skill lookup | Adapt catalogue concept #735 |
| SemanticMemory | DB fact query; consolidate no-op | Defer #48; reject unscoped query |
| WorldModel | DB entity/cache snapshot | Adapt canonical projections #735; no alternate source of truth |

### Interaction Engine — Planning
Paths: src/Engines/Planning/Implementations/ (Engine.php suffix except CognitiveOrchestrator).

| Source | Observed behavior | Disposition / owner |
|---|---|---|
| CapabilityRouting | registered callback invocation | Consolidate native registry #735 |
| Execution | callback execution/history | Keep native execution/action journal #613/#489 |
| Planning | generate/decompose/validate plan | Adapt bounded typed plan validation #613 |
| Recovery | failure/retry state | Keep native recovery #613/#710 |
| ResourceAllocation | in-memory allocations | Keep native booking/assignment #630 |
| Retry | policy data; retryWithBackoff no-op | Exclude execution; native bounded retry |
| Scheduling | in-memory schedule data | Keep canonical scheduler #613/#630 |
| Synchronization | in-memory sync state | Defer #476; no second queue |
| TaskDecomposition | subtask prioritisation/scheduling | Adapt bounded step definitions #613/#489 |
| Workflow | in-memory registry/execution state | Adapt schema concept; existing Smart Tasks authoritative #613 |

## Cross-domain integration and ownership
| Consumer | Native authority | Intelligence reuse |
|---|---|---|
| CRM #629 | clients/properties | verified identity and duplicate suggestions, missing data |
| Scheduling #630 | canonical availability and collision checks | eligible slot ranking, known preferences |
| Quoting/jobs #629/#701 | price and lifecycle rules | recommend next action, readiness only |
| Finance #684 | service invoices/payment receipts | deterministic totals, evidence and reconciliation |
| Onboarding #733 | native company/service/calendar APIs | resolve known facts, choose starter defaults |
| Smart Tasks #613 | native action runner and permissions | config and action proposal, zero-token routine paths |
| Assistant #474 | native context and tool registry | exact intent, deterministic read/response, bounded fallback |
| Teams #489 | existing runtime | objectives, priorities, eligible action ranking |
| Reporting #721 | canonical scoped metrics | deterministic summaries; verified forecasts later #738 |

## Delivery order and MVP boundary
- Continue P0 business/security/release work independently. #735 contracts, provenance and resolution, #710 existing model wiring and #196 events parallel against agreed ports. #737 corpus/baseline can begin immediately.
- #733, #474, #489 and #613 integrate in parallel after their respective contracts and canonical handlers are ready. Job Completion within #613 provides safe core owner notice + invoice preparation under approval; optional timesheets, next-job, customer delivery/report depend on real capability, never fabricate. All four #613 outcomes launch together. #720/#721 extend existing outcomes after MVP; all 50 prior IDs preserved; #725–#729 superseded. #738 advanced learning, watches and optimisation deferred.
- #473 verify actual desktop/mobile first-run and end-to-end, provider off, real bounded model, two-company isolation, approvals, replay and exact main CI. Public website #182 marketing follows evidence.
- Evaluation #737: identical synthetic corpus before/after; record calls, tokens, cost, p50/p95, accuracy/completion, intervention count and unsafe writes. Mandatory zero external model calls for declared structured supported paths and zero unauthorized writes. Unknown baseline remains unknown; no advertised percentage until measured. Keep model-off fallback and exact audit receipts. Staging approval required before GO.


## Reasoning integration contract — 19 December

Existing native `server/intelligence/contracts.ts` validates bounded tenant evidence and proposals; `best-action.ts` selects or abstains on scoped fresh ranking; `server/workforce/runtime/compose.ts` currently describes single-turn drafting. Extend these boundaries rather than invent a second orchestration service. See [reuse map](FINAL_ARCHITECTURE_REUSE_MAP.md).

| Stage | Required artifact | Existing owner / reuse candidate |
|---|---|---|
| Deterministic gate | Canonical facts, constraints, resolution or explicit reason to escalate | #735 |
| Zero | Complete independently usable proposal with assumptions, evidence, costs, risks and action candidates | #710 governed proposer |
| Infinity | Independent alternative plus explicit challenges to Zero; not merely a critique | #710 critic/participant orchestration |
| Unity | Both complete immutable proposal artifacts, synthesized third proposal with retained/rejected elements and reasons | #710 arbiter/orchestrator adaptation |
| Variation | Distinct feasible options evaluated against actual capacity, scope, margin and consent | #735/#792/#738 |
| Verification | Deterministic constraints, evidence provenance, unresolved contradictions and abstention | #737/#920/#966 |
| Authorization | Fresh canonical policy and approval, separate from recommendation | #364/#489/#966 |
| Learning | Verified outcome linkage, dedupe and shadow evaluation | #738 |

Infinity should form its alternative from the common evidence before comparing Zero where practical; Unity must receive both complete proposals, not only scores or summaries. Independence is a property of evidence and process, not role labels. Budget exhaustion or missing required artifacts yields explicit abstention or separately permitted lower-assurance path, never a false Unity result. Reserve all required calls within #710 company/run/month limits; no Free hosted inference, no direct participant tool writes. Preserve full proposal lineage within bounded tenant retention and redaction. No automatic learning-driven permission expansion.

Prior donor audit evidence (original #930, now #710): five passing isolated runners but risk/early-synthesis bypass probes and unsafe local-provider defaults; #931 records six of eight passing smoke files, missing dependencies and scope/consent/dedup defects; #920 records nonfinite evidence and false independence risks; the Wisdom audit (original #922, now #738) records duplicate outcomes and missing scope. Do not import these behaviors unchanged. Original tests and mounted native integration remain required. This is a contract target, not proof of runtime implementation.
