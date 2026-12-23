# Zapier, Make and n8n bridge (#359)

> Current authority: [final architecture](../FINAL_PRODUCT_ARCHITECTURE.md), #615, #707 and #476. Legacy connector IDs are compatibility identifiers, not product names. No public API or automatic paid activation authorized by this note.

A bridge lets an outside automation put a lead into Titan Zero and hear about new bookings. Every request is
signed with a secret that only the company admin and the automation know.

## Set one up [admin]

1. In the app, as an admin, create a bridge: `POST /api/connectors/bridges` with
   `{ "label": "Zapier leads", "connectorId": "supercharged", "allowedActions": ["lead.create"],
   "outboundUrl": "https://hooks.zapier.com/...", "outboundEvents": ["booking.created"] }`.
   `outboundUrl` and `outboundEvents` are optional. The events you can receive today are `booking.created`
   and `message.received` (a customer's own chat message). `job.completed`, `quote.accepted` and
   `invoice.paid` were refused in the original bridge implementation; current supported events must be verified against native handlers and #476/#196. Do not infer absence of jobs, quotes or invoices from an old connector limitation.
2. The answer holds `address` and `secret`. The secret is shown this once. Put it in the automation's secret
   store, not in a step's plain text.
3. `GET /api/connectors/bridges` lists bridges without secrets. `DELETE /api/connectors/bridges/<bridge>` removes
   one, which stops both directions at once.

Bridges are part of the connector platform, so they are on only when `CONNECTORS_ENABLED` is on and migration
0036 has run.

## Send a lead in

`POST <app>/api/bridge/<company>/<bridge>` with a JSON body and two headers:

- `x-titan-timestamp`: the current time in Unix seconds.
- `x-titan-signature`: the hex HMAC-SHA256 of `<timestamp>.<raw body>` with the bridge secret.

Body: `{ "action": "lead.create", "requestId": "<the run's id>", "input": { "name": "...", "email": "...",
"phone": "...", "message": "...", "origin": "hipages" } }`. A name and an email or phone are required. `origin` is
optional and keeps where the enquiry first came from: website, hipages, oneflare, airtasker, google, facebook,
instagram, referral or other. Sending the same `requestId`
again returns the first lead (`created: false`), so retries are safe.

Answers: 200 with `{ ok: true, result: { leadId, created } }`; 400 with the list of problems; 401 for any
signature, timestamp, replay or unknown-bridge problem; 403 for an action the bridge does not list; 429 past 60
requests a minute. Leads are in `GET /api/connectors/lead-inbox` (admin).

## Receive booking events

Each new booking is posted to the bridge's `outboundUrl` with the same two headers plus `x-titan-event` and
`x-titan-delivery-id`. Check the signature the same way before trusting the body. Failed deliveries are tried up
to three times.

## Hipages, Oneflare and Airtasker (#358)

None of the three publishes an API that sends leads to other apps (checked 13 December 2026; Oneflare's help and
business pages now redirect to Airtasker). Their leads arrive in the app and by email. To bring them in, forward
the lead emails to a Zapier Email Parser or Make mailhook, map the name, contact and message, and send
`lead.create` with the matching `origin`. The lead inbox then shows the source and links a customer who already came
in another way.
