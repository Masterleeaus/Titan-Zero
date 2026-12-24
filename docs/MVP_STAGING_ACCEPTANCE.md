# MVP staging acceptance — operator runbook (#473)

Status: **NOT EXECUTED**. Source baseline b0c3e0136ac1b998e829b9b0ee8615ac395e2674. This runbook is a repeatable test procedure, not a release approval. Recheck the actual deployed commit and current route contracts before running. Do not mark a blocked or skipped case passed.

## Preconditions and evidence

- Use an isolated staging environment with disposable synthetic data, a separate PostgreSQL instance and a test mail sink. Never use production customer records, credentials, payment accounts or live recipients.
- Record the deployed main SHA, image/build digest, migration inventory, browser and phone versions, UTC time, staging hosts, plugin SHA and relevant non-secret feature flag values. Record the CI run and job conclusions for that exact candidate.
- Provision the restricted desk_app role as documented in the CI workflow. Configure credential encryption and native auth, with test-only secrets outside the repo. Enable CHATBOT_BOOKINGS_ENABLED and its required CHATBOT_SECRET_KEY for the booking path. Do not weaken role checks or RLS to run the scenario.
- Confirm the jobs (#673), invoice (#682), availability (#688), booking UI, stale-quote reconciliation, staff self-service and Front Desk changes required by the current scope are actually integrated and reachable. If any is missing, mark the corresponding case BLOCKED; an API workaround does not pass a browser case.
- Run the positive journey in a desktop browser and repeat on a phone-sized viewport with separate synthetic records. Use a real phone for final mobile acceptance; an emulator is useful but not a substitute. Use browser developer tools to inspect response status and resource IDs; redact tokens, cookies, secrets, personal data and challenge codes from evidence.

## Fixtures

Create two independent companies A and B through the approved native onboarding/fixture mechanism. Create owner A, owner B, a switcher belonging to both, and staff A with active A-only membership; optionally create an unassigned staff A2. Use test mailboxes and generated credentials, not shared passwords. In each company create separate customer/property, service, calendar and staff records; use similar names to catch accidental global lookup. In A create a fixed AUD 100.00 service, 60 minutes, active, with 10% explicit quote tax (11000 cents total). Configure a Melbourne calendar with a future weekday 09:00–17:00 working window, and a separate slot for the stale-quote case. Use the approved fixture mechanism if calendar setup UI is not yet exposed; missing supported setup for an actual operator is a release gap. Record fixture IDs in the private test record, not in public logs.

## Browser acceptance matrix

| ID | Action | Pass condition |
| --- | --- | --- |
| A01 | Register, verify email, sign in, recover password and sign out as a test account. | Native flow works; old password fails after reset; protected requests after logout/refresh revocation fail. No Central/Logto login or redirect. |
| A02 | Sign in as the platform admin using two-step challenge; test expired/replayed challenge and a backup code twice. | No session before successful challenge; replay denied; ordinary user MFA remains optional. Do not capture the secret or backup codes. |
| A03 | Switch A → B → A as switcher, revoke B membership from an authorized account, retry stale B session and direct B resource request. | B disappears; stale membership and cached data cannot authorize a B write or reveal B rows. |
| B01 | Owner A creates/opens customer and property in Customers and service in Services. | Saved IDs and company match A, service price is 10000 AUD cents and duration 60; B's matching names do not appear. |
| B02 | Select service, calendar, staff and future date in booking workspace. | Slots come from the canonical availability API, not from a booking-list complement. Calendar hours, staff restrictions and timezone are respected; no past slots. Confirm a displayed slot. |
| B03 | In separate sessions attempt the same slot simultaneously; retry the successful request with the same idempotency key after a simulated lost response. | Exactly one booking succeeds for the conflicting slot; repeat returns existing identity, not another booking. A stale expectedVersion move/cancel is rejected; UI reloads authoritative state. |
| B04 | Explicitly bind the booking to A's customer/property and create its quote with 10% tax. | Immutable service version, customer, duration and booking snapshot match. Subtotal 10000, tax 1000, total 11000 cents. Retry does not create another quote. |
| B05 | Mark quote sent and approved through the actual workflow, then convert to job. | Exactly one job and linked visit; staff/time match booking. No assumption that marking sent proves email delivery. Replay conversion returns existing IDs. |
| B06 | Open assigned staff's phone session and move visit through arrival → in progress → completion with a synthetic note. Try unassigned actor and B staff first. | Assigned actor can act only within authorized A scope; unauthorized actor denied; note persists. Operator completes job after required evidence; premature completion refused. |
| B07 | Create invoice from the completed job/approved quote, issue it and record AUD 40.00 via cash and AUD 70.00 via PayID. | Invoice total 11000, then paidCents 4000 and 11000 with correct lifecycle; exactly two receipts. Replay first receipt with same key does not increase balance. No external payment charge. |
| B08 | Lose response after a committed booking/payment/quote action, reload or reconnect, reconcile and retry safely. | Original resource identified; no duplicate record or receipt. Do not manually fabricate a new key for uncertain outcome. If UI cannot recover after reload, record FAIL. |
| B09 | Separate booking: create quote, then reschedule before job conversion; repeat for draft, sent and approved snapshots. | Stale snapshot cannot newly send/approve/convert. Explicit audited supersede/reissue recovers a usable quote, preserves original history, and only current valid quote converts. Test concurrent reissue/retry and cancellation. |
| B10 | Separate linked visit: move/cancel before arrival; repeat after arrival/start. | Pre-start change synchronizes visit; cancellation leaves job for explicit disposition. After arrival/start, change refuses with no partial mutation; UI shows actionable conflict. |
| B11 | Owner B and unauthorized staff attempt A IDs in customer, service, quote, booking, job, visit, invoice and receipt paths; attempt supplied companyId override. | No A data returned or changed. Same-company invalid IDs cannot be distinguished from foreign missing resources where contract promises 404; invalid input fails safely. |
| B12 | Disable connection or simulate transient errors; repeat on actual mobile browser. | Clear pending/error state; no false success, hidden duplicate or cross-company cache. Record viewport, device and screenshots with secrets redacted. |
| C01 | In Stripe **test mode** (test keys and webhook secret set in the admin Stripe tab on staging, never in the repo), owner A buys the Assistant plan from Billing with a Stripe test card; then a member of A tries to buy; then use Stripe's test clock or dashboard to renew, fail one renewal, retry it, and cancel; repeat with the Agent Teams plan. Pair a test plugin site to A throughout. | Checkout opens only for the owner. After payment the subscription is active for A only, with Stripe's period; paid AI works in the app and the plugin site reports A's plan. Renewal extends the period; a failed payment pauses paid AI until the retry succeeds; cancelling ends it. Company B never gains access. Each Stripe event replayed from the dashboard changes nothing. Record event IDs, not card details. |

For timezone coverage, use an additional future Melbourne DST transition fixture whose working window and slot times are known in UTC. Check displayed local times, explicit offsets, gaps/overlaps and persisted instants; compare actual engine results, not hand-built client slots. For B03/B08 use a test proxy that drops the response only after the server commits, or controlled request replay in a disposable environment. Do not simulate a real charge.

## Source contract cross-check (not a browser substitute)

- Native auth: [auth routes](../server/routes/auth-routes.ts) and [two-step routes](../server/routes/two-step-routes.ts); company membership and revocation remain #471.
- Current main browser surfaces: /login, /register, /two-step, /app/customers, /app/services, /app/quotes. Verify jobs, invoices and booking paths from the integrated [App router](../client/src/App.tsx), rather than assuming proposed paths already exist.
- Booking mount is /api/chatbot/bookings; its existing CRUD paths append /bookings, /bookings/:id and /bookings/:id/cancel. Candidate #688 adds /calendars and /availability under that mount, with calendar_id, from, to, service_id and optional staff_user_id/duration_minutes. Use explicit offsets and the existing idempotency header and expectedVersion contract. See [wiring](../server/modules/chatbot/wiring/mount.ts) and [booking router](../server/modules/chatbot/booking-routes/router.ts).
- Business prefix /api/desk/business: GET /bookings/:bookingId/handoff (owner/admin exact booking contact and current binding; no cache), POST /bookings/:bookingId/customer-binding (verified:true, explicit customer/property and expectedVersion from the current booking), POST /bookings/:bookingId/quote (expectedVersion, current bound customer/property and booking service; draft only), PATCH /quotes/:quoteId/status, POST /quotes/:quoteId/job, PATCH /jobs/:jobId/visits/:visitId/status, PATCH /jobs/:jobId/status, POST /quotes/:quoteId/invoice, PATCH /invoices/:invoiceId/status and POST /invoices/:invoiceId/payments. Invoice payment takes amountCents, currency, method and idempotencyKey. See [business routes](../server/routes/core/business-workflow-routes.ts). Use authorized test actors; do not inject company IDs.
- Compare audit and persisted resource counts in the disposable DB using an authorized operator. Business and booking retries must not duplicate receipts or mutation side effects. See [mounted handoff regression](../tests/postgres/tenant-postgres-booking-business-handoff.test.mjs) and [schema registry](MVP_SCHEMA_REGISTRY.md). No direct database edits to manufacture a pass.

## Required AI acceptance (#710, #474, #489, #613)

The reactive Assistant, three MVP teams and required Smart Task outcomes are in MVP. Run the following on isolated staging only, with synthetic records, owner-approved caps and secrets provisioned outside source. See [provider configuration](WORKFORCE_MODEL_PROVIDER.md).

| ID | Action | Pass condition |
| --- | --- | --- |
| AI01 | Disable model; request Customer count, Job count, Overdue invoice count and Business overview as owners A/B and a member. | Authorized counts match canonical records; unauthorized reads fail closed; zero external attempts; core stays usable. |
| AI02 | Configure approved staging model and paid synthetic owner A; B remains Free. Request a short draft and refine the previous draft. | One bounded logical turn per request, draft only, company A run/audit and settled provider receipts. No customer send or record mutation. Free B cannot start paid drafts or create a model run. |
| AI03 | Request AI business review as A, then member, revoked owner and foreign actor. | Only authorized aggregate counts enter provider context; denied actors receive no review. |
| AI04 | Configure each MVP coordinator; request explicit Sales, Operations and Finance Administration drafts. Pause/resume/retire a coordinator and test revoked and foreign access. | Persisted team identity and live restrictions govern dispatch/delivery. Separately verify actual authorized team duties and approvals; drafting alone does not pass that case. |
| AI05 | With deliberately small approved caps, exercise exhaustion, missing key, bounded 429 retry and ambiguous timeout/outage via approved fault injection. | No dispatch above cap, uncontrolled retry or uncommitted delivery; unknown usage conservatively accounted; deterministic core remains usable. |
| AI06 | Exercise required native Smart Task outcomes and bounded settings request; confirm explicitly, inspect actual run and history, verify denial and Free cap. | Supported deterministic runs use zero model calls; bounded interpretation is validated/capped; no unapproved external sends. |
| AI07 | As paid A, ask a general question ("How quickly should I follow up a quote?"), then a follow-up ("Make that shorter"); then ask "How many jobs?". Repeat as Free B, then as A with the AI limit used up. Switch company and reload. | A gets one labelled AI answer per question, each with the notice "This AI-generated output is subject to site viewing or staff confirmation."; drafts and AI reviews show the same notice, and "Copy draft" pastes the draft followed by the notice; the provider request holds only the typed question and earlier general AI answers, never counts, records or drafts. "How many jobs?" is a verified count with zero model calls. B gets "not supported" with no model run. A used-up limit shows the AI usage limit message. The on-screen conversation clears on company switch and reload; nothing is stored server-side. |

Record redacted run/call IDs, actual provider input/output usage, accounted micros, outcomes, actor/company labels and candidate SHA. Synthetic transport tests do not satisfy real configured-provider acceptance. Record missing duties or unavailable staging as BLOCKED, not passed.

## Domain and Front Desk acceptance

On staging aliases with equivalent host routing, then the authorized target-host cutover preflight: verify titanzero.io is the public site and its login links target titanzero.pro; inspect redirect targets, HTTPS, cookie scope/secure attributes, recovery and logout. No legacy host or Central/Logto configuration is needed for login. Do not run destructive tests against public production domains.

Use a disposable WordPress site and follow [Front Desk connection](FRONT_DESK_CONNECTION.md) including exact-host compatibility. Record plugin/server versions. Test standalone Free booking with Supercharged unreachable; pair a separate connected site, verify signed tenant-bound requests, replay/wrong-site rejection and revoke. Verify connected booking uses the canonical authority; existing hosted FAQ/AI success does not establish connected booking. A missing booking contract is BLOCKED, not passed. Record both modes in #477.

For paid quote/invoice follow-through (#589/#597 in Scheduling & Enquiries Manager), the owner opens the authenticated native Bookings workspace, enters the opaque confirmed connected booking reference and explicitly confirms authority to review the record in the active company. No customer data or booking reference is carried in a cross-site URL. Verify a foreign company reference is denied and that changing the reference resets review consent. Only an exact current confirmed booking may mount the customer/property binding and draft quote handoff. The browser fixture is `node scripts/test-booking-handoff-browser.mjs`; separately verify the actual signed plugin/native PostgreSQL journey. No automatically sent quote, issued invoice, payment, or unapproved transfer is implied. The separate paid site entitlement and draft trial admission remain required.

## Database recovery rehearsal

On the exact candidate, run Node 22.13+ npm ci, npm test, npm run build, npx tsc --noEmit, node scripts/typecheck-strict-scope.mjs, npm run lint, node scripts/check-migration-inventory.mjs and node scripts/check-schema-authority.mjs. Record exit codes and skip counts; do not treat an unavailable or failing check as green. Check the [PR workflow](../.github/workflows/pr-checks.yml) for the full required suite, including real PostgreSQL, security and Docker.

Use distinct isolated databases for fresh boot, upgrade/reapply and recovery. For fresh boot, build first, provision desk_app on the empty disposable PostgreSQL instance and run the documented [boot check](../scripts/boot-check-fresh-db.mjs) with BOOT_PG_DISPOSABLE=true and BOOT_PG_URL pointing only to that instance. Apply the manifest in order, inspect migration inventory and exercise health. Run the tenant PostgreSQL preparation and tests using disposable-only variables exactly as in CI.

For recovery, take a backup of a populated synthetic staging candidate, restore it to a separate isolated DB, compare counts and key relationships, rehearse supported down/reapply paths with the published migration SQL, and verify tenant tests again. In particular verify the linked-booking down refusal preserves data and leaves the migration state consistent. When down refuses on live-linked records, stop and restore or roll forward with a reviewed migration; do not force-drop, edit historical SQL, run db:push or disable constraints. Record the operator, commands, exit codes, migration IDs, row counts, recovery time and any manual decisions. A successful fresh boot alone is not recovery evidence.

## Evidence record (copy for each run)

Run ID / UTC:
Main SHA / image digest / migration head:
Staging hosts / plugin SHA / flags (non-secret):
CI URL / completed jobs / skipped jobs:
Desktop browser / phone model and browser:
Fixture company labels / redacted resource IDs:
Case ID / PASS, FAIL, BLOCKED or NOT RUN / expected vs observed / evidence URL:
Database recovery source and isolated target / before-after counts / restore duration:
Open defects / responsible issue / retest candidate:
Operator / independent reviewer or recorded owner exception:
Decision HOLD or GO / reason:

HOLD if any mandatory case is not PASS, required CI is missing or fails, staging differs from the reviewed candidate, credentials or tenant data leak, recovery is unverified, or either Front Desk mode is not accepted. GO only after the responsible release owner verifies the complete evidence and records approval in #473. Reactive Assistant, MVP Agent Teams and required Smart Tasks are mandatory; only explicitly deferred features are not blockers. See [MVP scope](MVP_SCOPE.md).

### Native dashboard and booking availability

- Test dashboard over the canonical `titanzero.pro` Host through its configured TLS proxy; it is explicitly a workforce host. Never allow arbitrary hosts or trust `X-Forwarded-Host` as an admission signal. A direct loopback Host still receives 404 on host-scoped cockpit routes.
- The native cockpit is read-only for current company owners/admins. Use the registered approval tenant migration 0098 (verify before release activation) before validating fresh-install activity/review. A missing approval schema must be reported as unavailable, not shown as an empty queue. Actual recent runs and approval exceptions are shown, not synthetic runs or tool-call exceptions; approval decisions remain separate.
- With `CHATBOT_BOOKINGS_ENABLED` unset/default-off, the native booking calendar-list URL is intentionally unmounted and can return 404; the business setup/overview must not invent an empty calendar list or fall back to another booking writer. For isolated staging only, verify the canonical booking migrations, current owner/admin scope, durable calendar setup and a valid existing `CHATBOT_SECRET_KEY` before enabling the exact `CHATBOT_BOOKINGS_ENABLED=true` flag. Do not rotate a stored key or activate widget, channels, workers, reminders or signed WordPress booking grants merely to remove a dashboard warning. The separate `TZFD_BOOKING_ENABLED` and per-site grant are required only for authorized connected WordPress booking, as documented in FRONT_DESK_CONNECTION.md.
