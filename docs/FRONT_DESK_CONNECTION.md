> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern: one native cleaning-business app, six lifecycle stages, 43 customer roles, five delivery surfaces and five public segments. Independent zero-hosted Free plugin and technical MVP have separate release gates. Source identifiers and dated evidence are not current product or deployment authority.

# Scheduling & Enquiries Manager — native connection

Titan Zero hosts the endpoints the Scheduling & Enquiries Manager WordPress plugin calls: pairing (`central-pairing/1`) and AI
answers (`tzfd-ai/1`). The contract names keep the word "central" because the plugin sends them; they are
names only. Titan Central sign-in was removed (#471). Titan Zero's own email and password login is the only
login, and the plugin does not need Central or Logto.

## How it works

- An admin creates a connection in Titan Zero under **Settings > Front Desk** (or
  `POST /api/front-desk/connections` with `{"label": "..."}`).
  The answer holds, once only, the site secret, a single-use pairing code (valid 24 hours) and the two
  `wp-config.php` lines to paste.
- Before entering the pairing code, verify that the plugin's signed endpoint host is in its exact-host allowlist. For a controlled staging site that needs an additional host, add the exact host with the `tzsem_ai_feature_hosts` filter before pairing, as shown in the cutover preflight below. Never use a wildcard or disable signature, nonce or tenant checks.
- In WordPress, the site owner pastes those lines and enters the pairing code on **Front Desk > AI Services**.
  The plugin calls `POST /api/tzfd/pair`. Titan Zero answers the signed eight-field assertion, which ties
  the site to the company.
- The plugin then signs each AI call to `POST /api/tzfd/v1/ai`. Titan Zero checks the signature, the
  five-minute window and the nonce, and answers a signed reply.
- Source contains FAQ/embedding and legacy signed Assistant/Team capability paths. Five-segment company feature/pack mapping is a target under #707/#1014/#1030 and requires approved catalogue and verified implementation. Standalone Free sends no customer data to Titan for hosted processing, telemetry, remote licence checks or hosted AI. Only advertise and enable tested, separately opted-in connected operations; fail closed and retain local behaviour.
- Other admin calls: `GET /api/front-desk/connections`, `POST /api/front-desk/connections/:id/pairing-code`
  (new code, same secret), `DELETE /api/front-desk/connections/:id` (revoke).

Secrets are stored encrypted with `CREDENTIAL_ENCRYPTION_KEY`. Pairing codes are stored only as hashes.

Hosted admission uses the verified existing paid capability grants and approved, separately funded draft-only trials (#1120); the proposed five-segment feature/pack mapping must be approved and verified under #707/#1014 before migration or activation. Both managed and BYOK require an owner-configured monthly company AI cap, request/field limits and durable shared accounting; managed also has an internal ceiling. Standalone Free has zero Titan-hosted customer-data processing, telemetry, remote licence checks or hosted AI. Separately opted-in connected features require verified scope, consent, entitlement and relevant budget; they are not part of standalone Free. No fixed included provider allowance is approved. See [hosted AI controls](FRONT_DESK_FREE_AI_BUDGET.md), #707/#1089/#1014. The endpoint accepts both contract names, `tzfd-ai/1` and `tzsem-ai/1`, and echoes the incoming version.

### Paid plan details in the plan reply (#1014)

For a paid site, the signed `tzfd-entitlements/1` reply also carries the keys the plugin's "Your plan" card reads (plugin `includes/class-tzsem-plan-summary.php`), after the unchanged `contract`, `site` and `plan_level`, so older plugins keep working (they read only those three, and the reply stays under their 4096-byte limit):

- `key_mode`: `managed` or `own_key`.
- `renews_at`: Unix seconds, only while the subscription is active and not cancelling.
- `addons`: always `[]` until add-ons are sold (#707).
- `usage`: this UTC month from the priced ledger. Titan-managed AI in A$ cents against the effective managed ceiling (managed plans only), and the owner's own monthly limits (A$ cents and tokens) when set.
- `usage_period`: `YYYY-MM`.

A Free reply never carries them. If they can't be read, the reply carries the plan level only. Code: `server/infrastructure/front-desk/plan-details.ts`.

## Environment

```
# Production paid provider credentials are tenant-owned in the encrypted server vault; no platform-funded fallback.
CREDENTIAL_ENCRYPTION_KEY=<base64 32 bytes>   # already used elsewhere
# optional model
TZFD_AI_MODEL=gpt-4o-mini
# defaults are titanzero.pro; set these only to point at another exact host
TZFD_FEATURE_ENDPOINT=https://titanzero.pro/api/tzfd/v1/ai
TZFD_PAIRING_ENDPOINT=https://titanzero.pro/api/tzfd/pair
```

## Canonical domain cutover preflight (#477, #615)

The sole application host is `titanzero.pro`; `titanzero.io` is the public website, not a pairing or hosted API origin. Since #477 the server default in `server/routes/core/front-desk-routes.ts` advertises `https://titanzero.pro/api/tzfd/v1/ai` (pairing at `/api/tzfd/pair` on the same host). `TZFD_FEATURE_ENDPOINT` and `TZFD_PAIRING_ENDPOINT` still override both.

The signed `feature_endpoint` returned by pairing must pass the plugin's exact-host check. Historical allowlist entries are compatibility evidence only; new deployment targets only titanzero.pro. Front Desk main (`TZSEM_AI_Pairing::feature_hosts()`, plugin test K0) allows `titanzero.pro`, `superchargedat.work` and `app.superchargedat.work`, and its pairing URL already defaults to `titanzero.pro`, so current clients accept the canonical default. A plugin build older than that allowlist rejects it: update to the compatible release before pairing. Legacy endpoint overrides are historical compatibility evidence only; do not use a retired host for new deployment or pairing.

Before release:

1. Verify HTTPS routing for both paths at `titanzero.pro`. Do not use the public marketing host. Keep the existing secret, wire contract names and site binding; do not create another tenant or booking writer.
2. Pair a disposable WordPress site using a new single-use code. Verify the signed assertion names the canonical feature endpoint, valid hosted calls work, replay and wrong-site/tenant requests fail, revocation works, and Free local booking remains usable with the hosted endpoint unavailable.
3. Record plugin and server commit IDs, the staging URL and test evidence in #477/#473. Remove the retired hosts from the plugin allowlist only when all supported clients have migrated.

For an administered staging site running the existing plugin, a temporary exact-host addition (not a substitute for releasing the compatible plugin) is:

```php
add_filter( 'tzsem_ai_feature_hosts', static function ( $hosts ) {
    if ( ! is_array( $hosts ) ) { return $hosts; }
    $hosts[] = 'titanzero.pro';
    return array_values( array_unique( $hosts ) );
} );
```

Rollback: restore the last verified pair of endpoint settings and the matching plugin allowlist, then re-pair the disposable site if its assertion was replaced. Do not disable signature, nonce or tenant verification to recover connectivity. No production deployment or canonical-host staging pass is asserted by this document.

## Database

Migrations **0030** (`tzfd_site_connections`, `tzfd_request_nonces`) and **0041** (Free AI ledger, receipts,
kill switch) run with the normal migration runner.
The company admin routes run in `withTenant()` as `desk_app`, behind the
`tzfd_site_connections_tenant_boundary` row-level security policy, so the `desk_app` role must exist
when 0030 runs (the admin routes fail closed without it). The pairing and AI endpoints look the site up
before the company is known, so they run as the app's owning login role, which RLS does not bind
(enabled, not forced).

## WordPress

```php
// wp-config.php (values from the create-connection answer after the cutover preflight)
define( 'TZSEM_CENTRAL_SITE_SECRET', '<site secret>' );
define( 'TZSEM_AI_PAIRING_ENDPOINT', 'https://titanzero.pro/api/tzfd/pair' );
```

Legacy hosted fallback must not be enabled for Free. Paid fallback requires entitlement and explicit scope.



Note: Front Desk keeps a pairing for one hour unless its own fix (stored pairing valid for a year) is merged.

### Signed booking create/reconcile (MVP #477; rollout gated)

`POST /api/tzfd/v1/bookings` accepts the existing `tzfd-booking/1` signed create envelope. The response on success is signed with the request nonce and contains `contract`, `site`, `idempotency_key`, `status: ok` and the canonical booking's `id`, `status`, `version`. A lost-response retry uses a fresh signed transport nonce with the **same** durable idempotency key and unchanged booking payload. Never create a local booking when connected mode has an uncertain result. Failures are unsigned HTTP errors and are not confirmation of a local or remote booking. No customer contact details are echoed.

Server rollout defaults off: both `CHATBOT_BOOKINGS_ENABLED=true` and `TZFD_BOOKING_ENABLED=true` are required, plus an explicit current-pairing native booking grant saved by a verified company owner/admin in Settings > Front Desk. Existing hosted-AI pairings and legacy operator allowlists grant no booking permission automatically; re-pairing or rotation invalidates the grant until separately authorized. `TZFD_BOOKING_CONNECTION_IDS`, if configured, is an additional exact-ID rollout filter, not authorization. Revocation removes access immediately at the transaction boundary. Keep the restricted `desk_app` role. The site binding, shared nonce, canonical booking and durable receipt commit atomically; bridge notification is best-effort after commit. The native grant is revisioned and audited within the pairing-row transaction; saving it does not start the server rollout. WordPress connected transport, customer consent/messaging, staging and release authorization remain separate requirements. Do not activate solely because this endpoint exists.

## Installed cross-server acceptance (#477)

**HOLD until the staging operator has verified isolation.** Follow the [staging acceptance runbook](MVP_STAGING_ACCEPTANCE.md). Use the exact candidate WordPress ZIP on a disposable WordPress installation paired to an isolated, mounted Titan Zero candidate, with synthetic records, separate databases and no production credentials, data or customer contact. Record both source SHAs and the ZIP SHA-256. Use two independent test sites or reset and verify all pairing state between connected and standalone runs.

| Case | Run on authorized disposable staging only | Evidence required |
| --- | --- | --- |
| Connected commit and retry | Pair the site, enable the separate booking grant, and map one form. Submit a synthetic booking through the installed plugin. In a controlled staging fault harness, suppress the reply only after the authoritative app write committed. Reload the client and retry the unchanged booking through the installed form; preserve the same durable request identity. | First attempt is not shown as confirmed. Retry resolves the original canonical booking/receipt; the app has exactly one newly created booking and one durable receipt, and WordPress has **zero** new local booking rows for the mapped form. No synthetic insertion of a receipt or a fresh retry identity. |
| Connected denial | On disposable fixtures verify a revoked connection and each required binding/replay denial using the acceptance cases in [#477](https://github.com/Masterleeaus/Titan-Zero/issues/477). | No new app booking or receipt, no successful confirmation, and no local fallback write. |
| Standalone Free | On a separate unpaired, unmapped test site with the app unavailable, create and then change a local booking through the installed plugin. | One local booking with the expected change; nothing written remotely. Standalone behavior does not establish connected availability. |

Record only redacted case outcomes, row-count deltas and safe resource references in #477 and [#473](https://github.com/Masterleeaus/Titan-Zero/issues/473); do not log credentials, request bodies or real customer information. Passing app CI (actual PHP connector through loopback HTTP/PostgreSQL) or the installed WordPress fixture with a simulated remote does **not** substitute for installed cross-server staging. If the staging fault harness cannot verify commitment before suppressing the reply, record **BLOCKED**, not PASS.
