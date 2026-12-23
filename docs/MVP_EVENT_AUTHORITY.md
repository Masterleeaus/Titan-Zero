# MVP event authority and delivery inventory

Refs #196, #613, #722, #735, #737, #473. Source reviewed at [0a49948](https://github.com/Masterleeaus/Supercharged/tree/0a49948c60237fc4cb8eb92a352edeafb170e774). This is a source inventory and integration boundary, not a deployed event bus or proof of delivery. Supercharged alone owns business records. Central/Scheduled mirrors and broad external bridge delivery are not MVP authorities.

## Existing producers and consumers

| Producer / owner | Current contract | Disposition for MVP |
| --- | --- | --- |
| [Business workflow routes](../server/routes/core/business-workflow-routes.ts), [business HTTP](../server/modules/business/business-http.mjs) | Authenticated company and live owner/admin role; mutation and audit append share restricted transaction. Actions include business.service.create/replace, business.quote.create/transition, business.job.create/transition, business.visit.create/assign/transition, business.invoice.create/transition and business.payment.record. | Canonical committed business records remain authority. Audit action names are not typed lifecycle events: a job transition is not necessarily completion, and payment record is not necessarily fully paid. |
| [Business audit SQL](../migrations/0050_business_api_authority.sql), [no-op metadata](../server/modules/business/business-mutation-result.mjs) | Append audit with company, actor, action and resource; suppress receipt for explicitly identified unchanged rows or creation replays. | Receipt is evidence of a mutation, not an outbox cursor or complete transition payload. Never trigger on uncommitted data, read requests, or no-op responses. |
| [Booking service](../server/modules/chatbot/bookings/booking-service.ts), [booking route adapter](../server/modules/chatbot/booking-routes/bookings-adapter.ts) | Creation calls emitBridgeEvent(scope, booking.created, ...) only when not replayed. Create/move/cancel accept actor-bound request idempotency through the adapter. | Booking source is canonical appointment state. Existing bridge signal is a best-effort hint, not proof of durable delivery or confirmation. Reminder must re-read appointment and current status. |
| [Bridge event bus](../server/connectors/bridge/event-bus.ts), [catalogue](../server/connectors/bridge/events.ts) | Optional in-process sink; no-op without sink, ignores sync/async failures, fresh UUID for dispatch. LIVE_BRIDGE_EVENTS lists booking.created and message.received only. job.completed, quote.accepted and invoice.paid are catalogue entries, not live subscriptions. | Do not promote catalogue names or bridge transport into a reliable internal queue. The catalogue comment predates canonical jobs/quotes/invoices; the live allowlist still excludes these events. Broad external delivery is deferred. |
| [Signed event verifier](../server/infrastructure/signed-events/signed-events.ts) | HMAC envelope, active key, tenant binding, type and freshness checks; idempotent consumer port with claim/release. | Retain for actual signed service boundaries only. A memory claim or claim and side effect in separate transactions is not durable exactly-once processing; retired Scheduled mirror is not a prerequisite. |
| [Smart Task trigger registry](../server/workforce/smart-tasks/triggers.ts), [runner](../server/workforce/smart-tasks/runner.ts) | Company-filtered active tasks; stable run key (company/task/version/trigger); runner claim and step-specific idempotency key. Memory claims are available; action port is injected. | #613 owns durable task/run execution, approvals and retries. Run key suppresses same-task replay but cannot by itself deduplicate the same business effect across tasks/versions. [Existing Smart Tasks notes](SMART_TASKS.md) describe storage and live wiring gaps. |

This inventory covers the reviewed core producers and the required Smart Task interfaces; it does not prove absence of other legacy/plugin producers. Before enabling any worker, inventory its mounted entry point and verify authority. Keep external connectors, voice and general chatbot delivery outside this MVP contract.

## Minimum shared contract (proposed for implementation in owning issues)

* A committed transition reference must carry a verified company, canonical record kind/ID, stable source occurrence identity, transition kind and version/evidence reference where supported. Derive the transition from the actual prior and resulting state within the authoritative domain transaction. No client or model may assert completion or tenant identity.
* Domain owner writes the business record and durable delivery intent atomically where asynchronous consumption is required. A rollback produces neither deliverable transition nor external effect. Consumers re-read fresh state and current authority before acting. Avoid exposing free text, secrets or customer details in event metadata; use references.
* Use a stable semantic effect identity across task versions and overlapping workflows, distinct from delivery-attempt ID and task-run ID. For a one-time effect it includes company, canonical record, effect kind and business occurrence; for a scheduled reminder include the agreed logical occurrence. Retry the same effect key after uncertain writes; never generate a new invoice or payment on replay.
* Job Completion (#722): distinguish visit completion from full job completion, validate job/evidence/quote relationship, prepare invoice through the existing canonical invoice action under approval. No direct writes to invoice or hours tables by a worker.
* Booking reminder checks current booking status/time; quote follow-up checks current quote status; overdue invoice reminder checks current due date and outstanding amount. Cancellation, acceptance or payment between queue and delivery must suppress obsolete actions. External communications remain draft or require configured consent/approval.
* Persist delivery outcome/retry schedule and bounded attempts under tenant-scoped claims; expose failure and reconciliation instead of silent drop. No generic new watch service, no competing scheduler or domain writer. #735/#736 resolve deterministic facts first; #737 measures zero model calls for supported structured paths.

## Implemented contract (#196)

[`committed-transition.mjs`](../server/modules/business/committed-transition.mjs) is the shared, pure contract for the minimum above. It is not a bus, queue or scheduler and has no production consumer yet; #613, #722, #489 and #735 adopt it in their own changes.

* `deriveCommittedTransitions` turns the locked prior row and the committed resulting row into typed kinds (for example `job.completed`, `quote.approved`, `invoice.payment_recorded`, `invoice.paid`, `booking.rescheduled`). A partial payment is never `invoice.paid`. A no-op, a replay or an identical row gives nothing. A row from another company, another record, an unknown status, a falling balance or an unversioned booking change is refused. Transitions carry references only.
* `semanticEffectKey` / `transitionEffectKey` hash company, record kind and ID, effect and business occurrence. Task ID, task version, run key and attempt are not inputs, so the same effect keeps one key across templates, versions and retries.
* `checkTransitionFresh` is the consumer's last check on a row re-read under its own tenant: `missing` for no row or another company, `superseded` when a booking was cancelled or moved, a quote was decided or an overdue invoice was paid, otherwise `current`.

Evidence: [unit tests](../tests/business/committed-transition.test.mjs) and the [disposable PostgreSQL scenario](../tests/postgres/support/committed-transition-scenario.mjs), which drives the mounted business routes and checks committed versus rolled-back writes, replays, concurrent duplicate payments, partial versus full payment and two-company denial.

## Booking reminder delivery recovery (#196)

The booking reminder dispatcher ([reminders.ts](../server/modules/chatbot/booking-providers/reminders.ts)) is the MVP's one customer-facing asynchronous send. Its ledger row (`chatbot_booking_reminder_sends`) is claimed as `sending` before the booking is re-read and the sender is called. The row now records `transport_started` in its existing `reason` column just before the provider call, so the two ways a run can stop are told apart without a schema change:

* Stopped after the claim, before the provider call: no send happened. After a 10-minute lease a later run takes the claim over, re-reads the booking and sends once. A run that lost its claim can neither start the send nor release the new owner's claim.
* Stopped during the provider call: delivery is uncertain. The row is never taken over or resent. Each run counts such rows (from the lease back 7 days) as `uncertain` in its summary, which the workers tick reports, so they reach reconciliation instead of vanishing.

Evidence: unit regressions in [chatbot-booking-providers.test.mjs](../tests/modules/chatbot-booking-providers.test.mjs) (they fail on the previous code) and a PostgreSQL ledger test in [tenant-postgres-chatbot.test.mjs](../tests/postgres/tenant-postgres-chatbot.test.mjs) covering the lease, a concurrent takeover race, token guards, company scope and uncertain counts. A booking whose reminder window passes while its claim is stuck still gets no reminder; that is reported nowhere yet.

## Legacy booking writers (#196)

Two mounted routes wrote the legacy `appointments` table, which canonical booking and the calendar never read, and raised `booking.created` to live bridges with a non-canonical ID:

* Voice chat widget booking (`POST /api/public/widget/session/:sessionId/book-appointment`): **moved onto canonical booking**, and voice booking stays on (owner decision, 23 December 2026). [widget-canonical-booking.ts](../server/modules/widget/widget-canonical-booking.ts) books through the booking service in one tenant transaction on the restricted role, on the company's only calendar. With no calendar or several, it writes nothing and the caller is told to book another way. The calendar's hours, notice and overlap rules apply. A repeat-request key makes a retried voice booking return the same appointment. `booking.created` (canonical ID) and the lead are raised only after commit. Tested in [tenant-postgres-widget-canonical-booking.test.mjs](../tests/postgres/tenant-postgres-widget-canonical-booking.test.mjs).
* Authenticated flow-automation `POST /appointments` (`server/routes/flow-automation/appointments.ts`): still a legacy writer. It is not part of the MVP booking path; retire it or map it to canonical booking in its owning issue.

## Evidence required before checking off #196

1. Inventory mounted producers/consumers, including booking confirmation/move/cancel, completion and invoice transitions, and document any legacy path explicitly disabled or deferred. Confirm exact current head and active feature flags; do not infer a mount from a helper.
2. Test actual committed vs rolled-back mutations, no-op transition and replay; verify tenant isolation, same effect across tasks, stale evidence, concurrent claims, crash after claim or after effect, retry exhaustion and recovery. Test signed tamper/freshness only for enabled external boundary.
3. Exercise the three MVP templates and Job Completion through the real #613 runner and canonical actions with provider absent, then bounded provider where needed. Verify no duplicate effects and no unauthorized writes; run disposable PostgreSQL and record exact CI/staging evidence in #473.

Existing receipt suppression is implementation evidence, not acceptance of a durable outbox. Keep #196 open until actual integrated delivery and verification are complete.
