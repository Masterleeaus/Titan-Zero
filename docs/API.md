# Titan Zero internal API v1

The app's own versioned API (#1407), for the Titan Zero app, the chatbot PWA and the Scheduling & Enquiries Manager plugin. Outside developer access (external keys, a developer portal and a public catalogue) is a separate, later product: #1117.

- **Contract:** [`docs/api/openapi-v1.json`](api/openapi-v1.json) (OpenAPI 3.1). The server also serves it to signed-in callers at `GET /api/v1/openapi.json`. Both are built from the same route declarations the server mounts (`server/api/v1/routes.ts`), and a test fails if the committed copy is stale. After changing a route, run `node --experimental-transform-types scripts/build-openapi-v1.mjs`.
- **Base path:** `/api/v1`

## Sign-in and roles

Send the app's sign-in token as `Authorization: Bearer <token>`. The business is always the one in the token, and nothing in the request can point a call at another business. Each operation declares its role in `x-titan-role`: `owner`, `owner or admin`, or `any member` (staff included). Service-token (#194) and customer access arrive with the resources that need them (see #1407).

## Responses

| Case | Body |
|---|---|
| One record | `{ "data": { … } }` |
| A list | `{ "data": [ … ], "nextCursor": "…" or null }` |
| An error | `{ "error": "plain message", "code": "STABLE_CODE" }` (`code` may be absent on older generic errors) |

Status codes: 400 invalid request, 401 sign-in required, 402 paid plan required, 403 not allowed for this business or role, 404 not found in this business, 409 conflicts with the current record (reload and retry), 429 too many requests, 500 failed, 503 a consistent current record is temporarily unavailable.

Stable codes so far: `INVALID_REQUEST`, `INVALID_CURSOR`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `VERSION_CONFLICT`, `IN_USE`, `RATE_LIMITED` and `PAID_PLAN_REQUIRED` and `BOOKINGS_UNAVAILABLE`, plus the lifecycle codes the business routes already return (for example `STAFF_VISIT_CONFLICT`, `PAYMENT_EXCEEDS_BALANCE`, `PAYMENT_LEDGER_UNVERIFIED`, `RECEIPT_REVERSED` and `RECEIPT_ALREADY_REVERSED`).

## Lists

`?limit=` from 1 to 100 (default 25), then pass the `nextCursor` you got back as `?cursor=`. The cursor is opaque, so don't read or build it. A full page means there may be more, and the last page can be empty. `nextCursor: null` means the end. Customer detail embeds at most 100 properties in `properties` and a `propertiesNextCursor`; continue with the child properties endpoint and that cursor.

## Creating records

Creates need an `Idempotency-Key` header holding a new UUID. For customer and property creation, an exact original-body retry returns the current matching, unedited live record and changes nothing. A different body, edited record or deleted record answers 409 `IDEMPOTENCY_KEY_REUSED` when using the same key. Tenant-scoped creation receipts survive resource deletion for the lifetime of the tenant. A property retry against a missing parent returns 404; the same retired property key cannot create a record under a replacement parent (409). Keys are scoped by business and resource type, but the resource UUID itself remains globally unique within its table; any conflicting existing UUID is refused generically without revealing another business. If that UUID is later freed, an independent business may use it with its own receipt; the original business still cannot resurrect its deleted record. Reconcile an uncertain request before allocating a new key; do not automatically generate one to retry a conflict. The services resource does not support hard deletion. Replacements send `expectedVersion`, and a stale version answers 409 `VERSION_CONFLICT`.

Payment recording and reversal keys are independently scoped by company, invoice and operation in the canonical ledger. An exact receipt retry by the same actor and body identifies the matching saved receipt in a consistent current invoice state without another audit or balance change. If that exact receipt was recorded and then reversed, the retry returns 409 `RECEIPT_REVERSED` with `paymentOutcome: recorded_then_reversed`; it is neither a new receipt nor proof that no payment was recorded. A changed body/actor or reused key conflict returns 409 without that outcome marker. Never automatically allocate a fresh key after an uncertain result; reconcile the original invoice and receipt history first. A typed locked history refusal may return `paymentOutcome: not_recorded` only for that exact failed recording attempt; an unmarked error remains ambiguous. Reversal is append-only record correction, not a refund or payout.

## Limits

120 requests a minute for each business and person, counted per server process. Over the limit, the answer is 429 `RATE_LIMITED` with `Retry-After` in seconds.

## Resources

| Resource | Operations |
|---|---|
| Services | `GET /services`, `POST /services`, `GET /services/{serviceId}`, `PUT /services/{serviceId}` (owner or admin; archive with `active: false`; no hard delete) |
| Customers | `GET /customers` (`?search=`), `POST /customers`, `GET /customers/{customerId}` (with properties), `PATCH /customers/{customerId}`, `DELETE /customers/{customerId}` (any member, except deletes: owner or admin; a customer or property with linked work answers 409 `IN_USE`) |
| Properties | `GET`/`POST /customers/{customerId}/properties`, `PATCH`/`DELETE /customers/{customerId}/properties/{propertyId}` |
| Invoices | `GET /invoices` (optional `?status=`), `GET /invoices/{invoiceId}`, `PATCH /invoices/{invoiceId}/status` (`issue`, `mark_overdue`, `void`), `GET /invoices/{invoiceId}/payment-instructions`. Owner or admin. Creating an invoice (paid plan) comes next; existing invoice and receipt maintenance does not create a new subscription or move money. |
| Payments | `GET /invoices/{invoiceId}/payments` (complete receipt history with reversals), `POST /invoices/{invoiceId}/payments` (record money the team received; the `Idempotency-Key` is the receipt key), `POST /invoices/{invoiceId}/payments/{paymentId}/reversal` (owner only; reverses one whole receipt recorded in error, nothing is deleted or refunded), `GET /payments` (raw company-wide receipt audit index, newest first, with reversal-record existence; `evidence: raw_record` is not verified receipt history or balance). Use the per-invoice receipt history for canonical evidence. A recorded receipt is never a bank or card settlement. |
| Smart Tasks | `GET /smart-tasks` (four stored Smart Task configuration records, state and current registered schedule only), `GET /smart-tasks/{taskId}`, `GET /smart-tasks/{taskId}/runs` (recent runs, newest first). Owner or admin. Read only: configuration state, including active, does not prove rollout, owner eligibility, dispatch or provider readiness. A concurrent activation change may answer 503 `SMART_TASK_SNAPSHOT_UNAVAILABLE`; refresh and retry. Turning a task on or off and changing it stay on the Settings routes. |
| Jobs and visits | Owner/admin: `GET /jobs`, `GET /jobs/{jobId}`, `PATCH /jobs/{jobId}/status`, `GET`/`POST /jobs/{jobId}/visits`, `PATCH /jobs/{jobId}/visits/{visitId}/assignment` and `/status`. Visit creation requires a UUID `Idempotency-Key` scoped to the company and bound to the original actor, job and normalized interval; unchanged exact replay returns the original visit and no new audit. Changed actor, job, interval, edited or deleted record returns 409 IDEMPOTENCY_KEY_REUSED; missing parent returns 404. Any current member may list or progress only their own assigned visits with `GET /me/visits` and `PATCH /me/visits/{jobId}/{visitId}/status`. Canonical competence, job-state and completion evidence checks still apply. Job status response is the four-field mutation projection, not a full job read. |
| Booking reads | Owner/admin only: `GET /calendars` (minimal identity/name/timezone), `GET /calendars/{calendarId}/availability` (canonical free slots only, `from`, `to`, optional `durationMinutes` or `serviceId`, at most 31 days), `GET /calendars/{calendarId}/bookings` (minimal time/status/version summary, bounded earliest-first list), `GET /bookings/{bookingId}` (same summary). No customer identity, metadata, busy coordinates, staff availability filter or writes. Default-off `CHATBOT_BOOKINGS_ENABLED`; authenticated eligible callers receive 503 `BOOKINGS_UNAVAILABLE` while off. Existing booking screens remain the authority for booking actions. |
| Booking writes | Owner/admin only, each with an `Idempotency-Key`: `POST /bookings` (`calendarId`, `customerName`, `customerEmail` or `customerPhone`, `startsAt`, `endsAt`, optional `serviceId`, `staffUserId`), `PATCH /bookings/{bookingId}/time` (`startsAt`, `endsAt`, `expectedVersion`), `POST /bookings/{bookingId}/cancel` (`expectedVersion`, optional `reason`). The canonical booking service checks hours, notice, staff, catalogue price and overlaps. Answers are the same minimal summary as the reads; customer details, metadata and the cancel reason never come back, and refusals use fixed messages: 409 `BOOKING_CONFLICT`, 409 `VERSION_CONFLICT`, 422 `BOOKING_REJECTED`. Same-key requests are serialized, and a key already in the booking ledger is answered from the ledger before any booking rule runs: an exact retry answers the first receipt while the booking is still as that write left it, even if a rule or the clock has moved on; a different body, or a booking that has since changed, answers 409 `IDEMPOTENCY_KEY_REUSED`. Keys belong to their caller and business. No customer messaging consent is recorded. Answers are `Cache-Control: no-store`, and nothing is sent to the external booking event bridge. 503 `BOOKINGS_UNAVAILABLE` while the booking switch is off. |
| Staff | `GET /staff` (optional `search`; cursor list of id, name and role, no email or login fields), `GET /staff/{staffUserId}/hours` (the person's own `weekly` hours as the day fields the booking rules read, with `timezone`, `version` and `generation`, or `hours: null` when only the calendar's hours apply), `GET /staff/{staffUserId}/time-off` (`from`, `to`, at most 366 days; cursor list of when the person is away, never the reason). Owner or admin; read only; every answer is `Cache-Control: no-store`. Staff ids are canonical UUIDs, the same scope the directory lists and visits can be assigned to; anyone else, or someone no longer active or no longer a member, is 404. Setting hours and time off stay on Settings for now. |

The internal v1 quote resource is temporarily held: authenticated requests to its quote paths return 503 `QUOTES_UNAVAILABLE` and are not advertised in OpenAPI. Use the existing desk quote screens. No v1 quote work runs under this hold.

The next resources, in order: verified quotes, invoice creation, booking actions, staff hours and time-off changes, Smart Task changes, workforce and approvals, customer access for the PWA, and service-token scopes. Ask for a missing field or action on #1407 rather than adding a one-off route.
