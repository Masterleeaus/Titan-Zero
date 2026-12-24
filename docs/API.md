# Titan Zero internal API v1

The app's own versioned API (#1407), for the Titan Zero app, the chatbot PWA and the Scheduling & Enquiries Manager plugin. Outside developer access (external keys, a developer portal and a public catalogue) is a separate, later product: #1117.

- **Contract:** [`docs/api/openapi-v1.json`](api/openapi-v1.json) (OpenAPI 3.1). The server also serves it to signed-in callers at `GET /api/v1/openapi.json`. Both are built from the same route declarations the server mounts (`server/api/v1/routes.ts`), and a test fails if the committed copy is stale. After changing a route, run `node --experimental-transform-types scripts/build-openapi-v1.mjs`.
- **Base path:** `/api/v1`

## Sign-in and roles

Send the app's sign-in token as `Authorization: Bearer <token>`. The business is always the one in the token, and nothing in the request can point a call at another business. Each operation declares its role in `x-titan-role`, and `x-titan-paid-plan: true` marks operations that need the Assistant or Agent Teams plan (otherwise 402 `PAID_PLAN_REQUIRED`). Roles are `owner`, `owner or admin`, or `any member` (staff included). Service-token (#194) and customer access arrive with the resources that need them (see #1407).

## Responses

| Case | Body |
|---|---|
| One record | `{ "data": { … } }` |
| A list | `{ "data": [ … ], "nextCursor": "…" or null }` |
| An error | `{ "error": "plain message", "code": "STABLE_CODE" }` (`code` may be absent on older generic errors) |

Status codes: 400 invalid request, 401 sign-in required, 402 paid plan required, 403 not allowed for this business or role, 404 not found in this business, 409 conflicts with the current record (reload and retry), 429 too many requests, 500 failed.

Stable codes so far: `INVALID_REQUEST`, `INVALID_CURSOR`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `VERSION_CONFLICT`, `IN_USE`, `RATE_LIMITED` and `PAID_PLAN_REQUIRED`, plus the lifecycle codes the business routes already return (for example `STAFF_VISIT_CONFLICT`).

## Lists

`?limit=` from 1 to 100 (default 25), then pass the `nextCursor` you got back as `?cursor=`. The cursor is opaque, so don't read or build it. A full page means there may be more, and the last page can be empty. `nextCursor: null` means the end.

## Creating records

Creates need an `Idempotency-Key` header holding a new UUID. Retrying with the same key and the same body returns the first result and changes nothing. Reusing a key with a different body answers 409 `IDEMPOTENCY_KEY_REUSED`. Replacements send `expectedVersion`, and a stale version answers 409 `VERSION_CONFLICT`.

## Limits

120 requests a minute for each business and person, counted per server process. Over the limit, the answer is 429 `RATE_LIMITED` with `Retry-After` in seconds.

## Resources

| Resource | Operations |
|---|---|
| Services | `GET /services`, `POST /services`, `GET /services/{serviceId}`, `PUT /services/{serviceId}` (owner or admin; archive with `active: false`; no hard delete) |
| Customers | `GET /customers` (`?search=`), `POST /customers`, `GET /customers/{customerId}` (with properties), `PATCH /customers/{customerId}`, `DELETE /customers/{customerId}` (any member, except deletes: owner or admin; a customer or property with linked work answers 409 `IN_USE`) |
| Quotes | `GET /quotes`, `POST /quotes` (paid plan; priced from the catalogue service), `GET /quotes/{quoteId}`, `PATCH /quotes/{quoteId}/status` (`sent`, `approved`, `declined`, `expired`), `GET`/`POST /quotes/{quoteId}/reissue` (booking quotes), `POST /quotes/{quoteId}/job` (approved quotes; the job is created once). Owner or admin. |
| Jobs | `GET /jobs`, `GET /jobs/{jobId}`, `PATCH /jobs/{jobId}/status`, `GET`/`POST /jobs/{jobId}/visits`, `PATCH /jobs/{jobId}/visits/{visitId}/assignment`, `PATCH /jobs/{jobId}/visits/{visitId}/status`. Owner or admin. Jobs are created from approved quotes. |
| My work | `GET /me/visits`, `PATCH /me/visits/{jobId}/{visitId}/status` (arrived, in progress, completed with a note). Any member, limited to the visits assigned to them. |
| Properties | `GET`/`POST /customers/{customerId}/properties`, `PATCH`/`DELETE /customers/{customerId}/properties/{propertyId}` |

The next resources, in order: bookings, staff and time off, Smart Tasks, workforce and approvals, customer access for the PWA, and service-token scopes. Ask for a missing field or action on #1407 rather than adding a one-off route.
