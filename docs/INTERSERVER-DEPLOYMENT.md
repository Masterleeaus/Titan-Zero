# Titan Zero deployment architecture — titanzero.pro

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native application and release, native identity and PostgreSQL; titanzero.io public marketing, titanzero.pro authenticated app. The integrated Titan Zero landing pages are the launch target; the separate website repository is a content/image donor, not a required launch deployment. Verify actual hostname routing on staging; do not infer server state.

**Original decision:** 14 December 2026; **target revised:** 23 December 2026
**Application:** Titan Zero is the only Titan Zero business application.
**Public site:** https://titanzero.io — integrated public landing pages in Titan Zero; website repository is content/image donor.
**Application origin:** https://titanzero.pro (registration, login, recovery and authenticated workspace).

## Domain and deployment boundary

- Deploy the Titan Zero Node/Vite application to `titanzero.pro` only.
- Serve approved integrated public marketing, pricing, documentation and support routes at `titanzero.io`; authenticated workspace remains `titanzero.pro`. Verify host routing, public/private boundary and login links.
- Front Desk remains the single WordPress plugin/distribution channel. It is not another Titan Zero SaaS application.
- Sorted, Scheduled and Skilled are donor repositories only. Their retained capabilities are modules inside Titan Zero; do not deploy separate customer-facing apps or preserve `*.at.work` app hostnames.
- Central/Logto are retired from the target architecture. Titan Zero owns native authentication, sessions, companies, memberships, roles, permissions and entitlements.
- Legacy hostnames such as `app.superchargedat.work`, `app.syncedat.work`, `app.scheduledat.work`, `app.sortedat.work` and `app.skilledat.work` are not target deployment destinations.

## Hosting inventory — still requires owner/host verification

The domain decision is approved; the following operational facts must be verified against the live InterServer/DirectAdmin account before a production release:

- DNS A/AAAA/CNAME records and TLS certificate for `titanzero.pro`.
- Exact DirectAdmin domain assignment, document root, Unix deployment user, SSH host/port/key/fingerprint and release directory.
- Runtime process manager (PM2/systemd/container), Node 22.13+ runtime, app port and reverse-proxy route.
- Production environment values and secret storage, PostgreSQL endpoint/roles, backup/restore point and migration sequence.
- Health URL, logs, worker processes, queue start/stop order and rollback procedure.
- Confirm `titanzero.io` and `titanzero.pro` resolve independently to their intended services over HTTPS.

Do not infer that the domain is live because it appears in documentation or a repository setting. Do not expose passwords, tokens, private keys or host fingerprints in GitHub files or logs.

## Required GitHub environments

Use separate staging and production environments. Production promotion requires reviewed code, passing CI/security checks, a tested immutable revision, verified backup and an approval gate. Store SSH and application secrets in the approved GitHub environment or host secret store, never in source control.

## Release sequence

1. PR and required CI/security checks pass; no red checks are bypassed.
2. Build the exact commit and record its SHA and artifact manifest.
3. Deploy to isolated staging on the approved `titanzero.pro` host after the hosting inventory above is verified.
4. Verify native login/recovery, tenant isolation, the MVP booking-to-invoice flow, Front Desk connected contract and health checks.
5. Rehearse rollback and database recovery before production promotion.
6. Promote the same tested revision with production approval; record the deployed SHA and smoke-test evidence.
7. Confirm `titanzero.io` remains the public site and `titanzero.pro` serves the Titan Zero application.

No separate At.Work application deployment is part of this plan. This document is a deployment contract, not evidence that DNS, hosting, migration or production cutover is complete.


## DirectAdmin reverse-proxy verification

For the reported DirectAdmin application installation, verify the **application-domain** virtual host maps HTTPS requests for `titanzero.pro` to its real local listener (reported port 5000; verify with the service owner). The marketing domain `titanzero.io` must remain a separate virtual host. Do not proxy every domain on the host or expose the Node listener publicly. Confirm whether DirectAdmin is using Nginx, Apache, or a combined configuration and use its supported per-domain persistent configuration mechanism; do not replace generated global templates or copy another site's proxy block.

After the reviewed build and restart, the operator should compare local and public status without exposing credentials:

```sh
curl -sS -o /dev/null -w 'Local home: HTTP %{http_code}\n' http://127.0.0.1:5000/
curl -sS -o /dev/null -w 'Local health: HTTP %{http_code}\n' http://127.0.0.1:5000/health
curl -sS -o /dev/null -w 'Public home: HTTP %{http_code}\n' https://titanzero.pro/
curl -sS -o /dev/null -w 'Public health: HTTP %{http_code}\n' https://titanzero.pro/health
```

A successful local response with a public error can indicate TLS, virtual-host, or reverse-proxy routing rather than an application build problem. Verify Host forwarding to the canonical app, HTTPS forwarding headers, WebSocket upgrade support where required, and preservation of API paths. Check the installed DirectAdmin web-server configuration syntax before a reload and do not restart/reconfigure unrelated services. The administrator must verify the actual deployment directory, Unix account, PM2 process and port; no host credentials or production changes are supplied by this guide.
