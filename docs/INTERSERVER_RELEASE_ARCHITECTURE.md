# Titan Zero release and deployment boundary

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native application and release, native identity and PostgreSQL; titanzero.io public marketing, titanzero.pro authenticated app. The integrated Titan Zero landing pages are the launch target; the separate website repository is a content/image donor, not a required launch deployment. Verify actual hostname routing on staging; do not infer server state.

**Original decision:** 14 December 2026; **target revised:** 23 December 2026
**Only customer-facing business application:** Titan Zero.
**Public website:** https://titanzero.io  
**Application / login / workspace:** https://titanzero.pro

## Deployment target

Titan Zero targets deployment as one application at `titanzero.pro`. Integrated public landing pages in this repository serve the marketing target titanzero.io; verify routing and public access in staging. The separate website repository is content/image donor only. Scheduling & Enquiries Manager remains the independent WordPress plugin and distribution channel, with standalone Free local booking.

Sorted, Scheduled and Skilled are donor repositories only. Their required capabilities are modules inside Titan Zero; they are not independent app deployments, login domains or permanent data authorities. Historical Synced and Agent Teams names, Solo commercial packaging and Smart Tasks capabilities do not establish separate applications. Central and Logto are retired from the target architecture.

## Prohibited target assumptions

- Do not deploy `app.superchargedat.work`, `app.syncedat.work`, `app.scheduledat.work`, `app.sortedat.work` or `app.skilledat.work`.
- Do not keep separate customer-facing `*.at.work` app shells or logins.
- Do not route Titan Zero authentication through Central or Logto.
- Do not expose authenticated application routes or private data on the marketing host.
- Do not interpret a repository configuration, old DNS record or historical document as proof of a live production domain.

## Release policy

1. PRs pass the repository CI, security and tenant-isolation gates.
2. Build and identify an immutable commit/artifact.
3. Verify the actual InterServer domain assignment, DNS, TLS, SSH identity, runtime, database, health route and backup/restore procedure.
4. Stage the candidate on the `titanzero.pro` application host.
5. Run native auth, MVP workflow, Front Desk integration, tenant-isolation and rollback checks.
6. Promote the same tested artifact with production approval.
7. Record deployed SHA, host verification, smoke tests and rollback evidence.

## Hosting facts still to verify

The target hostname is decided; the actual DNS, TLS certificate, DirectAdmin document root, SSH host key/port/user, process manager, reverse-proxy mapping, database connection, environment secrets and health endpoint still require direct host verification. No production readiness claim is made by this document.
