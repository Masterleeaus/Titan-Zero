# Workforce model provider (MVP #710)

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern: one native cleaning-business app, six lifecycle stages, 43 customer roles, five delivery surfaces and five public segments. Independent zero-hosted Free plugin and technical MVP have separate release gates. Source identifiers and dated evidence are not current product or deployment authority.

The native runtime mounts the authenticated reactive Assistant and explicit Sales, Operations and Finance Administration team drafts. Hosted Smart Task setup uses the shared tenant model provider and ledger and requires a paid plan; deterministic setup remains available without inference. These are integrated code paths, not proof of live provider configuration or autonomous team duty acceptance. No direct provider transport from consumer modules.

## Current commercial gate — draft implementation, not release-ready

#707/#1089 require explicit owner-configured monthly company caps for both funding modes plus an approved internal managed ceiling. No default amounts or five-segment managed credit/ceiling mapping are approved. Legacy ceilings are historical contract parameters; admission must use explicit versioned feature/pack grants, not old SKU names. All hosted work must share the business ledger across funding switches and pools. Free has no hosted inference. Legacy policy must not be used for commercial activation.

## Configuration (disabled unless explicitly configured)

- WORKFORCE_MODEL_ENABLED: literal true enables adapter construction only.
- WORKFORCE_OPENAI_API_KEY: provision as an owner-managed secret. No default or reuse of legacy keys.
- WORKFORCE_OPENAI_MODEL: explicit approved Chat Completions model identifier; no default.
- WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS: optional explicit positive whole-number context window (minimum 2) for the approved configured model. Verify against provider model metadata before setting. No implicit model window or default token allowance. When set, the adapter checks conservative redacted input plus reserved output before any reservation/dispatch; oversized context is refused, never silently truncated. Invalid configuration disables adapter construction. Unset preserves existing byte, request, run and monthly ceilings. This does not grant model access or replace actual token/usage verification.
- WORKFORCE_MODEL_TIMEOUT_MS: 100–30000, default 10000.
- WORKFORCE_MODEL_REASONING_EFFORT: optional; one of none, minimal, low, medium, high or xhigh (case-insensitive). Sent as `reasoning_effort` only when set. Reasoning models spend hidden reasoning tokens inside `max_completion_tokens`, so at their default effort a short draft can stop with `finish_reason: "length"` and the adapter reports `incomplete`. Leave it unset, or blank (spaces count as blank), for models without reasoning; an unknown value keeps the model off and startup logs say why. Accepted values depend on the model and are not checked at startup: a value the configured model does not take makes every call fail as unavailable (the provider answers HTTP 400). When it is set, the startup line names it so an operator can check it against the provider's model page.

Owner decision, 18 December 2026 (#710): first live setup uses `gpt-6-luna` with `WORKFORCE_MODEL_REASONING_EFFORT=low`. Prices read 17 December 2026: input 100000 and output 500000 US-dollar micros per million tokens; recheck before go-live. The A$ settings are under "AI prices in A$" below.

Owner decisions on AI limits (#710, #1089): the $8 Assistant and $25 Agent Teams monthly caps of 18 December 2026 are superseded. Jason then chose per-request token limits for each kind of request (17:12 UTC that day; the rows below), with each business's monthly cap set by its owner (`company_ai_monthly_budgets`, migration 0077) and no built-in amounts. The legacy `WORKFORCE_MODEL_*_MONTH_*` settings below apply only outside commercial mode.

### Agent Teams per-request token limits

Owner decision, 20 December 2026 (#489, Jason, card press on the limits proposed there): the Agent Teams' AI wording is limited per request by team, read from `WORKFORCE_MODEL_DOMAIN_POLICY_JSON` with `WORKFORCE_MODEL_DOMAIN_POLICY_REVISION` (`server/workforce/runtime/commercial-runtime-config.ts`). The code keeps no default; these rows are the approved values to configure. Each team has one draft scope today, so each team's limit covers all of that team's AI drafts.

| Team | Scope (`domain` / `action` / `field`) | Input | Output | Total | Sized for |
|---|---|---|---|---|---|
| Sales | `sales` / `draft` / `response` | 2000 | 300 | 2300 | one quote follow-up |
| Finance Administration | `finance-admin` / `draft` / `response` | 1500 | 250 | 1750 | one payment reminder |
| Operations | `operations` / `draft` / `response` | 6000 | 600 | 6600 | one morning schedule brief (up to 50 visits) |

Message subjects and the site viewing or staff confirmation note are fixed wording and never use AI. The three duties on main today write their messages from fixed wording and use no tokens; these limits apply when a team uses the model to word an output.

<!-- agent-teams-token-policy:start -->
```json
[
  {"domain":"sales","action":"draft","field":"response","maxInputTokens":2000,"maxOutputTokens":300,"maxTotalTokens":2300},
  {"domain":"finance-admin","action":"draft","field":"response","maxInputTokens":1500,"maxOutputTokens":250,"maxTotalTokens":1750},
  {"domain":"operations","action":"draft","field":"response","maxInputTokens":6000,"maxOutputTokens":600,"maxTotalTokens":6600}
]
```
<!-- agent-teams-token-policy:end -->

Production combines these rows with the Assistant and Front Desk rows in one JSON array. Exceptions: none by default. The owner may grant one scope a higher limit for a set time, with a reason and an end date, through the exception receipt in `domain-token-policy.ts`; until a canonical receipt resolver exists, no live exception is accepted. An exception never lifts earned autonomy rules or the monthly caps, and no AI output can start a direct money transfer out of the business, which always needs fresh owner approval.

### Approved price and spend caps

Read by `server/workforce/runtime/model-policy-env.ts` for the priced budget (`model-budget.mjs`). All eight are required when the model is enabled. Each must be a plain positive whole number with no default; anything missing or malformed keeps the model off. Prices and spend are in millionths of a dollar (micros).

- WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION: price of one million input tokens for the configured model.
- WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION: price of one million output tokens.
- WORKFORCE_MODEL_MAX_RUN_TOKENS and WORKFORCE_MODEL_MAX_RUN_MICROS: the most one run may use and spend.
- WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS and WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS: the most one business's Assistant may use and spend in a month.
- WORKFORCE_MODEL_TEAMS_MONTH_TOKENS and WORKFORCE_MODEL_TEAMS_MONTH_MICROS: the most one business's Agent Teams may use and spend in a month.

A run cap above either monthly cap is refused. The old daily settings (`WORKFORCE_MODEL_MAX_COMPANY_DAY_*`) are no longer read; a server that only has them keeps the model off and its startup log names the missing monthly setting.

Example: a model priced at $0.15 per million input tokens and $0.60 per million output tokens uses 150000 and 600000. An $8 monthly Assistant cap per business is 8000000.

How the allowances work (migration 0076, `pool` column on `workforce_model_budget`):

- Every receipt records which allowance paid for it: `assistant` (the reactive Assistant and the Front Desk assistant), `team` (Agent Teams runs) or `smart_task` (Smart Task setup). One allowance running out never stops another, and one business's spend never counts against another's.
- The month is the UTC calendar month, read from the database clock after the business's budget lock, like the day in PR 1077. A request that waits on the lock across midnight on the last day of a month is checked and recorded in the new month. The Front Desk Free meter uses its own Australia/Melbourne month (docs/FRONT_DESK_FREE_AI_BUDGET.md); the two are separate budgets.
- Smart Task setup keeps its own daily allowance from `SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS` and `SMART_TASK_SETUP_MAX_COMPANY_DAY_MICROS`.
- Receipts written before 0076 are kept: runs named `smart-task-setup:*` become `smart_task`, the rest `assistant`. The down migration refuses while any Agent Teams receipt exists, so no team spend is relabelled.

Reading these settings grants no entitlement and starts nothing. Which businesses may use AI is an owner decision wired at startup separately.

### Which businesses may use AI

Current policy #1089: all hosted AI requires paid admission, including Assistant, Team, Smart Task AI and FAQ inference. Local deterministic operations remain independent. The recognized identifiers are in server/workforce/runtime/ai-feature-access.ts:

- Paid plan only: `assistant`, `agent_team`, and `workforce_run` (the shared runtime that serves both).
- Also paid only: `smart_task_step` (a Smart Task's narrow AI step to classify, extract, summarise or draft, only when its deterministic checks could not decide, capped per step by MAX_AI_TOKENS in server/workforce/smart-tasks/validate.ts; #613 "Low-token architecture"), `smart_task_setup` (the AI free-text addition in Smart Task outcome settings, #732) and `front_desk_faq` (Front Desk Free answers, which also stay under their own monthly meter, docs/FRONT_DESK_FREE_AI_BUDGET.md). Smart Tasks' deterministic steps make no model call at all.

No hosted AI feature is included in Free. An unknown feature means no.

A business has a paid plan when one of its owners (an active account that is not deleted) holds a subscription that is active and not past its period end, on a plan that is active, is not named free, and has a monthly or yearly price above zero. Subscriptions must explicitly bind to the requested business and its owner; unbound or cross-company subscriptions are denied. A missing plan, an unreadable price or a database error means no AI.

Server start builds the model draft settings from the settings above plus WORKFORCE_OPENAI_API_KEY (server/workforce/runtime/model-draft-config.ts) and asks for `workforce_run` through the feature access check as the authorize step, so this runtime is paid plan only. It is asked again on every model call, so a plan that lapses stops AI at the next call. The startup log says either "AI model settings found: Assistant and Agent Teams AI is for paid-plan businesses only" or which setting is missing, never a value. The process-wide runtime resolves company and actor from authenticated requests, checks current paid entitlement before run creation and throughout inference, and binds run UUIDs to durable audit and priced receipts. Team drafts additionally require a current owner/admin and exactly one active matching persisted coordinator.


Fixed HTTPS endpoint, no redirects, no tool definitions, no raw provider error returned. The adapter sets store=false, which does not itself guarantee zero provider retention. Review provider data terms and tenant consent before staging.

### Question trimming (#710)

Owner decision, 18 December 2026 (Jason): questions are made as small as they can be before they reach the model. `server/workforce/runtime/question-trim.ts` removes only what carries no meaning: extra whitespace, and empty or missing fields in structured context. It never shortens words or drops a value that is present.

- A model request may carry `optionalContext`: up to 8 fragments the request can do without, most useful first. The provider redacts each one and adds it whole, in order, only while the input still fits the byte limit, the request's token cap, its total cap and the configured model window (`minimizeContext`). The prompt itself is always sent in full, or the call is refused before any reservation.
- Assistant: questions and drafts are compacted. In a follow-up, the question is required and the earlier turns are optional context, newest first, so the oldest turns drop first when room runs out.
- Front Desk: the site's question is compacted before the draft call.
- Smart Tasks: an AI step gets compacted text, and missing or blank inputs are left out. Smart Task setup already sends only a normalised phrase of at most 256 characters.

## Integration contract

- Obtain company and run from authenticated, authorized runtime records, never model output or client tenant fields. Load context within that scope. Supply a real company-aware redactor. The adapter checks scope syntax, not membership.
- Implement ModelBudgetPort using the durable, atomic company/run budget authority and an owner-approved price table for the configured model. Before each attempt reserve input allowance and max output, including spend; reject unknown price/configuration. The byte-based input allowance is intentionally conservative but not a verified tokenizer upper bound. Enforce the actual model/token policy; fail closed on usage overflow. Persist a server-assigned UUID `callId` for each logical model turn before dispatch. Pass it in `ModelRequest`; all bounded 429 retries retain that identity and increment `attempt`. Atomically enforce uniqueness on `(companyId, runId, callId, attempt)`, including settled attempts; never return another reservation handle for an existing key. A new logical turn needs a new UUID, not a replay of an ambiguous call. Reconcile persisted reservations after process failure; do not retry uncertain transport outcomes. The adapter does not send internal identities to the provider. Null usage means unknown billed usage, never zero: retain worst-case reservation until reconciliation.
- Settle actual known usage and release only unused reservation. Avoid double charging in recordTokens when integrating with the run engine. If settlement fails, deny result delivery and keep reservation for recovery.
- Only HTTP 429 can retry, at most once, with a fresh budget reservation; ambiguous network/timeout/5xx failures do not retry. Provider outputs are untrusted text, never tool calls or approvals. Redact/validate output before exposure or logging.
- Compose, health and authorized run execution are wired to the durable budget. Verify the deployed candidate independently; missing configuration or outage must leave deterministic reads usable. Test isolated staging with an owner-configured key, two-company denial, exhaustion and outage before claiming MVP AI readiness.

## Verification

Run `node --experimental-transform-types --test tests/workforce/model-provider.test.mjs tests/workforce/model-draft-config.test.mjs tests/workforce/compose-model-draft.test.mjs`. The disposable PostgreSQL suite mounts the actual Assistant route and persists run/audit/price receipts (`tests/postgres/tenant-postgres-workforce-model-provider.test.mjs`); use the disposable-only CI setup. Transport is synthetic; no production key is needed. See [staging acceptance](MVP_STAGING_ACCEPTANCE.md) for configured-provider and browser evidence.


## Commercial ledger foundation (draft, not mounted)
Hosted commercial AI admission requires an explicit, positive owner-set monthly company AUD ceiling. A token ceiling is optional and applies independently in addition; older token-only settings remain readable and saveable but cannot admit hosted AI. Reservations share the existing lock across funding modes and pools, with a separate explicit internal managed ceiling. Missing or invalid monetary caps and unresolved non-AUD costs deny new reservations. The ceiling governs Titan’s conservative reservation ledger in UTC calendar months, not the provider’s invoice or activity outside Titan using a BYOK key. Unknown usage retains its reservation; any observed provider overrun is charged and can block future admissions rather than being clipped to the ceiling. Live owner policy persistence and lock-coordinated refresh, verified grants, credential selection, currency normalization and all mounted callers remain required before activation.


### Live commercial reservation policy

A commercial ledger port requires `resolveCommercialUnderLock(client, companyId)` to read current authoritative budget/grant policy through the same restricted tenant transaction after acquiring the company advisory lock. Owner policy writes must serialize on `pg_advisory_xact_lock(hashtextextended(companyId::text,710))` as well. Missing/revoked policy, changed funding/tier/price identity, malformed caps or resolver error denies the reservation. Current caps, not the configuration snapshot, govern every reservation including retries. Existing reservations remain accounted when caps are lowered. This contract is not itself an owner settings store or runtime mounting; those are required before commercial activation.

## Assistant per-field token limits

Owner decision, 20 December 2026 (#474): each kind of Assistant request has its own per-request token limit. The Assistant route tags each reactive run with its kind (`modelAssistantField` in the run.created audit), chosen from the branch the server took, never from prompt text or the client. The token policy reads that tag to pick the entry. Input is counted conservatively (UTF-8 bytes plus 256), so the limits leave room for non-English text.

| Domain · action · field | Request | Max input | Max output | Max total |
|---|---|---|---|---|
| `assistant` · `general_reply` · `question` | General question | 2000 | 300 | 2300 |
| `assistant` · `general_reply` · `follow_up` | Follow-up with up to 3 earlier turns | 6000 | 300 | 6300 |
| `assistant` · `draft` · `text` | Draft, rewrite or summary | 1500 | 400 | 1900 |
| `assistant` · `revise_draft` · `previous_draft` | Revise the previous draft | 3000 | 400 | 3400 |
| `assistant` · `business_review` · `counts` | AI business review | 1000 | 300 | 1300 |

The route asks for 300 output tokens for answers and the review, and 400 for drafts; the policy entry still caps it. Team drafts made through the Assistant use their team's own entry (#489). An Assistant run with no kind (no current caller) uses `assistant` · `draft` · `response`, which is left unset so it fails closed.

Server setting (one line in the environment; add the team and Front Desk entries alongside):

```
WORKFORCE_MODEL_DOMAIN_POLICY_JSON=[{"domain":"assistant","action":"general_reply","field":"question","maxInputTokens":2000,"maxOutputTokens":300,"maxTotalTokens":2300},{"domain":"assistant","action":"general_reply","field":"follow_up","maxInputTokens":6000,"maxOutputTokens":300,"maxTotalTokens":6300},{"domain":"assistant","action":"draft","field":"text","maxInputTokens":1500,"maxOutputTokens":400,"maxTotalTokens":1900},{"domain":"assistant","action":"revise_draft","field":"previous_draft","maxInputTokens":3000,"maxOutputTokens":400,"maxTotalTokens":3400},{"domain":"assistant","action":"business_review","field":"counts","maxInputTokens":1000,"maxOutputTokens":300,"maxTotalTokens":1300}]
```

Owner exceptions (a reason and an end date for one field) go through the exception receipts in `domain-token-policy.ts`; the live receipt store is not mounted yet.

## Front Desk and Smart Task setup token limits

Owner decision, 22 December 2026 (#710, Jason, 23:15 UTC): a Front Desk draft reply gets 2,000 input and 256 output tokens. Smart Task setup (reading the overdue-invoice minimum from the owner's words) gets 1,000 input and 48 output tokens, sized to the code's own limits: a question of at most 256 characters and a fixed 48-token answer. Jason did not change that proposal.

A Front Desk question can be up to 1,000 characters. In English that fits with room to spare (about 1,650 counted tokens at the longest). A long question in a language with non-Latin letters counts more bytes and can be refused; that was the trade-off Jason chose.

<!-- front-desk-smart-task-token-policy:start -->
```json
[
  {"domain":"front_desk","action":"draft","field":"response","maxInputTokens":2000,"maxOutputTokens":256,"maxTotalTokens":2256},
  {"domain":"smart_task","action":"setup","field":"overdue_minimum","maxInputTokens":1000,"maxOutputTokens":48,"maxTotalTokens":1048}
]
```
<!-- front-desk-smart-task-token-policy:end -->

Add these two rows to `WORKFORCE_MODEL_DOMAIN_POLICY_JSON` with the Assistant and team rows. Every request kind the app can send now has an approved limit.

## Titan's managed AI ceiling

Owner decision, 22 December 2026 (#710, #1089, Jason, 23:19 UTC): when Titan pays the AI provider (managed funding), each business's monthly managed AI spend is capped at A$20 on the Assistant plan and A$50 on the Agent Teams plan. Agent Teams includes the Assistant, so its A$50 is the total, not A$50 on top of A$20. Each owner's own monthly cap (`company_ai_monthly_budgets`) still applies underneath, and a business using its own key (BYOK) is not limited by this ceiling. Without these settings the code refuses managed AI.

```
WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS=20000000
WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS=50000000
```

## AI prices in A$

Owner decision, 22 December 2026 (#710, Jason, 23:59 UTC): the provider charges in US dollars, but every cap is in A$, so prices are converted at a fixed rate of **A$1 = US$0.65**. That is close to the rate in mid-December 2026; if the Australian dollar falls further, real spend can run slightly above a cap, which Jason accepted over a more cautious rate. Recheck the rate and the provider's price each month, and change `WORKFORCE_MODEL_PRICE_REVISION` whenever either changes.

For `gpt-6-luna` at the 17 December 2026 list prices (US$0.10 input and US$0.50 output per million tokens), each A$ price is the US price divided by 0.65, rounded up to the next whole micro:

```
WORKFORCE_MODEL_PRICE_CURRENCY=AUD
WORKFORCE_MODEL_PRICE_REVISION=gpt-6-luna-2026-12-17-usd0.65
WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION=153847
WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION=769231
```

## One plan covers the app and Front Desk

Owner decision, 23 December 2026 (#710): one eligible current paid company plan gives AI in both the app and the Front Desk plugin from one company monthly budget. Plugin dispatch still requires an explicit current site grant; the signed plan level alone is not activation. A plan's origin records where it was sold:

- An app-bought plan, managed or BYOK, gives the same tier in the plugin. Front Desk AI on a managed plan uses Titan's key within the A$20 or A$50 ceiling; on BYOK it uses the company's own key.
- A plugin-bought plan (sold as BYOK only) gives the same AI in the app, with the company's own key.
- A plugin-origin managed plan is never sold and gives no AI anywhere.
- Plugin-bought plans still get no phone, voice or missed-call features. Any such gate must use `commercialGrantAllowsVoice`.

Both surfaces share the owner's monthly limits, Titan's managed ceiling and one ledger. A managed ceiling configured above the approved amount fails closed. No paid catalogue or checkout is opened by this runtime policy; existing plugin-origin checkout remains BYOK-only and closed until separately verified. Free local workflows do not use the hosted provider.
