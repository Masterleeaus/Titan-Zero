# Historical identity decision and migration reference

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

Native Titan Zero identity, membership and tenancy under #471 are authoritative. No Central or Logto login, separate control plane or legacy hostname. Preserve evidence and compatibility only. [Original note](https://github.com/Masterleeaus/Titan-Zero/blob/ac4d29ac59ecf444041ae74461dc956fa35ee12e/docs/working/LOGTO_CENTRAL_INVENTORY.md) contains prior investigation; use current #471 and #473 acceptance for any changes.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Logto and Central inventory (#471, #615)

Written 14 December 2026, from `main` at the time. Read-only: this list changes nothing in the app. It is the first
migration gate in #471 ("inventory all Logto SDKs, issuer validation, OIDC routes, client IDs and secrets, callback
URLs, environment variables, deployment services, database resources, tests and documentation").

## The short version

- Supercharged already has its own login: email and password (bcrypt), sign-up, one-time codes, password reset,
  JWT access tokens with a refresh cookie, and session revoke. That stays, and becomes the only login.
- Central sign-in (Logto behind Titan Central) is an extra button on the login page. It is off unless
  `CENTRAL_SSO_ENABLED=true`. No Logto SDK is installed: the OIDC client is our own code.
- So retiring Central is mostly removal, plus the gaps #471 lists for native auth (a protected auth schema,
  several companies per user, MFA, and the tests).
- Two pieces live in Central folders but are not about login, and must be moved, not deleted: the signed event
  checker, and the Front Desk pairing contract.

## 1. Login code to remove

Server, `server/infrastructure/central-sso/` (18 files): OIDC flow, discovery, PKCE, ID-token checks, account
resolver, session gate, sign-in, pending-login store, access check, tenant membership, link assertion and query,
service client, outbox events, feature flags, selection contract, HTTP handlers, config.

Server, `server/infrastructure/central-oidc/` (5 files): `config.ts`, `feature-flags.ts`, `oidc-client.ts`,
`pkce.ts`, and `signed-events.ts` (see section 3, keep).

Server, `server/infrastructure/central-link/` (3 files): signed account-link assertions to Central and its service
client.

Routes: `server/routes/core/central-sso-routes.ts`, mounted by `mountCentralSso(app)` in `server/routes.ts`
(lines 38 and 120 to 122). It always answers `GET /api/auth/central/status` and mounts the rest only when the flag
is on.

Client:
- `client/src/pages/LoginPage.tsx` (from line 116): the "Titan Central" button, its status check and the
  `central_error` messages.
- `client/src/components/settings/TitanCentralConnect.tsx`, shown in `client/src/pages/Settings.tsx` (lines 22
  and 580).
- The "Central Time (CT)" strings in `client/src/i18n/locales/*.json` and Settings are the US time zone. Not
  related, leave them.

Script: `scripts/central-link-request.mjs`.

## 2. Settings, secrets and addresses

In `.env.example` (lines 14 to 25), all off by default:

- `CENTRAL_SSO_ENABLED`
- `CENTRAL_OIDC_ISSUER` (example `https://auth.titanzero.io/oidc`)
- `CENTRAL_OIDC_CLIENT_ID`, `CENTRAL_OIDC_CLIENT_SECRET`
- `CENTRAL_OIDC_REDIRECT_URI` (callback `/auth/titan/desk/callback`)
- `TITAN_OIDC_RESOURCE` (`urn:titan-central:app:supercharged`)
- `CENTRAL_API_BASE_URL` (`https://titanzero.pro`)
- `CENTRAL_LINK_SIGNING_KEY`, `CENTRAL_LINK_SIGNING_KID`

Not checked from here, for the owner: whether any of these are set on a live server, and whether a Logto tenant
or Central deployment is running. #471 says not to delete a live Logto deployment or its data until account
migration, cutover and rollback are proven.

## 3. Pieces to keep and move

- `server/infrastructure/central-oidc/signed-events.ts`: HMAC check for signed events between apps. The Scheduled
  booking mirror uses it (`server/infrastructure/scheduled-booking-mirror/config.ts` and `consumer.ts`). This is
  service-to-service, which #471 keeps. Move it to a neutral folder and drop the Central wording.
- Front Desk pairing and hosted AI: `server/routes/core/front-desk-routes.ts` (`POST /api/tzfd/pair`,
  `POST /api/tzfd/v1/ai`) and migration `0030_tzfd_site_connections.sql`. These already run in Supercharged. Only
  the contract name `central-pairing/1` and the plugin constant `TZFD_CENTRAL_SITE_SECRET` say Central.

## 4. Database

Tables made for Central sign-in, all safe to drop only after cutover:

- `desk_central_identity_links` (migration 0018)
- `central_sso_pending_logins` (0019, widened by 0029, which also adds function
  `app_central_desk_find_link_companies`)
- `central_link_issued_nonces` (0025, listed as required in `scripts/run-safe-migration.mjs` line 84)

Removal must be a new numbered migration with a tested down path. The old migrations stay, because the chain
is append-only.

## 5. Tests and CI

- `tests/infrastructure/central-*.test.mjs` (22 files plus `central-oidc-fixtures.mjs`) and
  `tests/scripts/central-link-request.test.mjs`.
- `.github/workflows/central-oidc-adapter.yml`.
- `tests/security/route-auth-allowlist.json`: six entries for `central-sso-routes.ts` (lines 557 to 597). The
  Front Desk pairing entry (line 609) stays.
- Migration tests that name the tables above: `tests/infrastructure/migration-runner.test.mjs`,
  `tests/postgres/support/tenancy-migration-chain.mjs`, `tests/scripts/migration-inventory.test.mjs`,
  `tests/scripts/migration-reconciliation.test.mjs`.

## 6. Documents

To retire or rewrite: `README_CENTRAL_LOGIN.md`, `docs/CENTRAL_LOGIN_AND_FRONT_DESK.md`,
`docs/CENTRAL_SUPERCHARGED_SSO.md`, `docs/working/central-decision-brief.md`.

To update where they mention Central or Logto: `README.md`, `STATUS.md`, `docs/README.md`,
`docs/README_DIRECTORY.md`, `docs/AI_WORKFORCE_ARCHITECTURE.md`, `docs/UNIFIED_WORKSPACE_ARCHITECTURE.md`,
`docs/INTERSERVER_RELEASE_ARCHITECTURE.md`, `docs/TENANCY-INVENTORY.md`, `docs/pricing/supercharged-pricing-proposal.md`,
`docs/working/owner-decisions.md`, `docs/generated/MIGRATION-INVENTORY-197.md`.

## 7. Front Desk plugin (other repo)

In `Titan-Zero-Trades-Front-Desk`, folder `titan-zero-scheduling-enquiries-manager/includes/`:

- `class-tzsem-ai-pairing.php`: pairs with `https://titanzero.pro/api/tzfd/pair` through `TZSEM_CENTRAL_URL`.
  titanzero.pro is now Supercharged, so the address holds. Only the names change.
- `class-tzsem-central-tenant.php`: stores the site's company pairing.
- `class-tzsem-central-entitlements.php`: asks `GET /api/tzfd/entitlements` for the plan (free, assistant or
  agent_team). Supercharged has no such route yet. That is a gap: it must exist in Supercharged before Central is
  switched off, or paid Front Desk sites fall back to Free.
- Also named in `class-tzsem-ai-connector.php`, `class-tzsem-ai-services.php`, `class-tzsem-ai-services-page.php`,
  `tzsem-cron-hooks.php`, the main plugin file, `tests/central-tenant/` and four docs.

## 8. What native auth still needs (#471)

The current login works, but #471 asks for more before it is the only one:

1. Auth records in a separate, locked-down Postgres schema, not readable through business APIs.
2. Several companies per user, with the active company chosen from a checked membership, never from the browser.
3. Invitations, account recovery and MFA where supported.
4. Moving any account that only ever signed in through Central, with no linking by email unless a checked rule
   allows it, and a controlled password reset if needed.
5. Tests for sign-up, login, logout, session rotation and revoke, recovery, MFA, several companies, role changes,
   cross-company denial, cookies, CORS, CSRF, rate limits and service tokens.
6. A staged cutover with a rollback.

## 9. Removal plan (owner answer, 14 December 2026: nobody signs in through Central)

No accounts need moving, so this is a straight removal. One pull request per step, each with its own rollback.

1. **Front Desk plan answer.** Add `GET /api/tzfd/entitlements` to Supercharged, signed and checked the same way
   as `/api/tzfd/v1/ai`, answering `free`, `assistant` or `agent_team` for a paired site. Default: the level is a
   per-company setting that a company admin or platform admin sets, Free unless set, until billing is wired. The
   Pro plan seed is not used for this, because the pricing proposal says it has no owner decision.
2. **Move the signed event checker** from `central-oidc/signed-events.ts` to a neutral folder and update the
   Scheduled booking mirror. No change in behaviour.
3. **Remove Central sign-in:** the login button and its messages, the settings card, the routes and their mount,
   the three server folders, the script, the tests, the CI workflow, the allowlist entries and the env lines.
4. **Drop the Central tables** with a new numbered migration that has a tested down path, and update the migration
   runner's required list and the migration tests.
5. **Update the documents** in section 6.
6. **Front Desk plugin:** rename Central to Supercharged in names and text. The address stays titanzero.pro, and the
   old constant `TZSEM_CENTRAL_URL` keeps working as a fallback so existing sites don't break.
7. **Native login work in #471:** locked-down auth schema, several companies per user, invitations, MFA and the
   tests listed in section 8. This is the larger piece and gets its own plan.
