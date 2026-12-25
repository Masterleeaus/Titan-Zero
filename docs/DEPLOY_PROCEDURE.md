# Current deployment procedure

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native application and release, native identity and PostgreSQL; titanzero.io public marketing, titanzero.pro authenticated app. The integrated Titan Zero landing pages are the launch target; the separate website repository is a content/image donor, not a required launch deployment. Verify actual hostname routing on staging; do not infer server state.

This is the operator guide for [`deploy.sh`](../deploy.sh) and the documentation outcome tracked in [#1052](https://github.com/Masterleeaus/Titan-Zero/issues/1052). It describes the checked-in script; it is not a release approval or evidence that a host, backup, restore, or deployment has been verified. Read the [staging acceptance runbook](MVP_STAGING_ACCEPTANCE.md) and [environment template](../.env.example) alongside it. Use the release gates in [#473](https://github.com/Masterleeaus/Titan-Zero/issues/473) and the current [MVP scope](MVP_SCOPE.md).

## What the script deploys

`deploy.sh` deploys the revision already checked out in its own directory. It does not fetch a branch, select a release, or verify that the checkout is the intended revision. Before running it, an authorized operator must select the reviewed candidate and record its commit SHA. Do not treat a successful command as staging acceptance or a production GO.

The order is:

1. Validate deployment mode, Node version and lockfile. Independently verify the intended PM2 daemon and registration before invoking the script; its early PM2 check is staging-only.
2. Run `npm ci`, build the app, and build the plugin backend. A failure here stops before database backup or migration.
3. Resolve the database target and deployment-only backup connection, verify the unique matching PM2 registration (the first in-script check for production), then create and decode a complete pre-migration PostgreSQL archive and publish it as a `.dump` file.
4. Apply `npm run db:migrate`.
5. Recheck PM2, then restart the selected process or start it if it is absent. The script never starts a second process as a fallback after a failed restart.

The current in-place build is not an immutable release switch. The running process can remain healthy while old static assets disappear or become incompatible with its backend. Use an approved maintenance window and see [immutable release preparation](IMMUTABLE_RELEASE_PREPARATION.md) to prepare a distinct release without touching the active checkout. The separate promotion/rollback procedure still needs host-specific operator verification.

The script uses `set -euo pipefail`. A command that exits unsuccessfully stops the run even when there is no custom `Stopped:` message. A build failure occurs before database changes. A migration failure can occur after earlier migrations have committed; the app is not restarted in that case.

## Prerequisites

- The reviewed revision is already checked out in the intended deployment directory. Confirm its commit SHA before proceeding.
- Use the registered migration chain before starting the app, opening the first-admin installer or running `npm run db:seed`. Required migrations 0001 and 0005 own the legacy `calls.agent_id` (varchar), `calls.engine_type` (text) and `calls.credits_used` (integer, default 0) columns; startup seeds no longer add these columns. On existing installations verify the applied chain and actual column types/default/nullability through the authorized operator preflight. If the schema is missing or has conflicting historical definitions, hold deployment and reconcile the reviewed migration history; do not use seed execution, a manual ALTER, or a new schema push to repair an unverified host.
- Node.js **22.13 or newer in major version 22**, npm, and the tracked `package-lock.json` are available. The script uses `npm ci`; it does not change the lockfile.
- PM2 is installed and available to the deployment user. Verify the intended service account, PM2_HOME and already-running daemon independently before inspecting its registry; PM2 CLI may start a daemon when absent. For existing applications confirm the intended unique physical checkout, interpreter and entrypoint, and no overlap with another app, before any install/build. With production’s later script check, an unexpected registration must be caught by the operator preflight, not after an in-place build. See [immutable release preparation](IMMUTABLE_RELEASE_PREPARATION.md). For an intentional first-time install, obtain separate host-operator approval before starting the daemon/app.
- PostgreSQL client tools `pg_dump` and `pg_restore` are installed and available in `PATH`.
- The intended `DATABASE_URL` is supplied by the approved environment or the checkout-local `.env` file. For staging, follow the separate staging requirements below; do not copy production values into a staging file.
- Required host, process, database, backup and recovery access has been verified by the authorized operator. Put secrets in the approved secret store or host environment; never commit values to `.env.example`, this document, or GitHub comments.

The `.env.example` file documents names and safe placeholders only. It does not establish which values are present on a live host.

## Production run

Production is the default when `DEPLOY_ENV` is unset. The default PM2 name is `agentlabs`. The script's status output uses `PORT` from the environment or `.env`, falling back to `5000`; that displayed port is not a health check or proof of the process's actual listener. Verify the live listener separately. The production path accepts only the default PM2 name; a different name is not a staging configuration. Both modes require a registered process to identify the same physical checkout, the selected absolute Node interpreter with no additional registered interpreter arguments, fork mode, and either the exact `dist/index.js` entry without arguments or the resolved npm executable with `run start`. The script verifies this before backup/migration and again before restart, refuses a registration appearing or disappearing after migration, and pins the same identity on initial registration. If an existing process points to an old checkout or uses a different runtime, stop and have the operator verify the existing registration; do not replace it or change its environment automatically. A matching registration still does not prove the effective runtime or that its stored environment points to the intended database. For npm entrypoints the nested application Node is resolved through the process PATH; verify that runtime, daemon/runtime argument overrides and the database privately before deployment. Production restarts deliberately preserve the existing environment.

From the selected checkout, after confirming the reviewed SHA and the approved production target, an authorized operator runs:

```sh
./deploy.sh
```

The script reads `DATABASE_URL` from the process environment first and then from `.env`. It checks PM2 before it creates the backup or applies migrations. It does not prove that the URL identifies the intended production database, so verify the target through the approved operator process without printing or recording the connection string.

## Staging run

Use the staging mode only after following [MVP_STAGING_ACCEPTANCE.md](MVP_STAGING_ACCEPTANCE.md) and verifying an isolated checkout, process, database target, both database pools, environment, and backup destination. A separate PM2 name or port alone does not prove isolation.

The checked-in staging guard requires `DEPLOY_ENV=staging`, a distinct `STAGING_PM2_NAME`, `STAGING_APP_DIR`, `STAGING_PORT`, `STAGING_DATABASE_URL`, `PRODUCTION_DATABASE_URL`, and explicit `STAGING_AUTH_DATABASE_URL` and `PRODUCTION_AUTH_DATABASE_URL` settings (an empty auth URL means that pool shares its environment's main database). It rejects staging main/auth database names that match production. The staging directory must resolve to this separate checkout; the registered PM2 process must use that checkout and the expected Node/npm configuration.

The script supplies the staging database URL and port to the process. Do not rely on an inherited production URL, use production data as a fixture, or treat the script's name/port checks as proof of host or role isolation. Record acceptance only from the synthetic-data cases in the staging runbook.

## Pre-migration backup

The default production backup directory is `$HOME/supercharged-backups`. Set `DEPLOY_BACKUP_DIR` to use an approved alternative. In staging the default is `$HOME/supercharged-backups-$STAGING_PM2_NAME`; a custom staging backup directory also requires `PRODUCTION_BACKUP_DIR` so the script can reject physical overlap with production.

A restricted application login may be unable to dump tables protected by forced row-level security (RLS). Keep that protection enabled. Provide a separate deployment-only `BACKUP_DATABASE_URL` through the operator's secret environment (not the application's `.env` or PM2 environment). The script confines both deployment-only backup URL variables to unexported shell values before any external command; npm build/install, PM2 and migration children do not receive them. It refuses either backup credential key in the deployment dotenv file without exposing its value. The PostgreSQL administrator should provision a dedicated login narrowly scoped to the intended database: access to connect and read the entire backup scope, including schemas, tables and sequences, and the RLS bypass required for a **complete** dump. PostgreSQL `BYPASSRLS` is a cluster-level role attribute; do not give it to the runtime application login, do not grant superuser/DDL/write privileges just for backup, and use a distinct dedicated role with access restricted to the approved database. Verify access and rehearse restoration in scratch first. If the dedicated role is absent or cannot read every table, stop rather than producing a partial dump or disabling RLS.

In staging use `STAGING_BACKUP_DATABASE_URL` supplied explicitly; an inherited production backup URL is ignored. Both must identify the same host, port and database as the corresponding migration URL; ambiguous connection-string target overrides are rejected. If no backup-specific URL is given, the script attempts the existing database login and stops if `pg_dump` fails. The backup password is kept out of pg_dump arguments and backup-only environment values are removed before migration/restart. The script never uses `--enable-row-security` to turn a restricted dump into an apparently successful partial backup.

The script creates a private custom-format dump named `pre-deploy-<UTC timestamp>-<random suffix>.dump`. It uses restrictive directory and file permissions, checks the archive catalogue, decodes the archive without connecting to a database, and publishes the finished file atomically. An interrupted or incomplete `.partial` file is removed. Continue only after the script prints `Backup archive decoded successfully` and gives the final path.

That message proves the archive could be read; it does **not** prove a restore. The deploy-time backup is local to the host and is not an off-host copy. The [backup plan](BACKUP_PLAN.md) records the intended off-host copies and the current gaps; this deploy script does not create the daily backup job, copy archives elsewhere, or rehearse a restore.

## Stop messages and next steps

Do not work around a stop message by changing the database, PM2 registry, or script on the host. Correct the reviewed configuration or escalate through the release owner. The script deliberately refuses to continue when it cannot establish the expected boundary. Table entries quote the full text after `Stopped:` unless identified as a Node diagnostic; the staging guard uses the same prefix.

| Message or failure | Meaning and next step |
| --- | --- |
| `DEPLOY_PM2_NAME may only use letters, digits, dot, dash and underscore.` | The requested process name is invalid. Correct the value in the approved deployment configuration. |
| `named staging requires explicit DEPLOY_ENV=staging.` | Production mode refuses a non-default PM2 name. Use the reviewed staging setup only if its full isolation checks are satisfied. |
| `STAGING_PM2_NAME must be a separate valid name, not agentlabs.` | Staging has no distinct valid PM2 name. Choose the approved staging process name. |
| `conflicting PM2 names.` | `DEPLOY_PM2_NAME` and `STAGING_PM2_NAME` disagree. Remove the conflict; do not guess which process to deploy. |
| `cannot resolve npm and Node executable paths for deployment.` | The deployment environment cannot resolve absolute executable paths. Fix the deployment user's PATH/toolchain before retrying. |
| `DEPLOY_ENV must be 'production' or 'staging'.` | The mode value is unsupported. Use one of the two documented modes. |
| `Node 22.13+ is required, found ...` | The active Node version is below the supported 22.13 minimum or is not major version 22. Select the reviewed Node runtime. |
| `staging needs STAGING_APP_DIR, STAGING_PORT, STAGING_DATABASE_URL, PRODUCTION_DATABASE_URL and explicit STAGING_AUTH_DATABASE_URL/PRODUCTION_AUTH_DATABASE_URL (empty means shared).` | One or more required staging settings are absent. Supply each explicitly; empty auth URLs are allowed only to mean shared-with-main for that environment. |
| `STAGING_PORT must be a canonical TCP port other than production port 5000.` | The staging port is malformed, outside the TCP range, or uses production's port. Correct it in the approved staging settings. |
| `STAGING_APP_DIR must exist.` | The configured staging checkout is missing or unreadable. Restore the intended checkout before deployment. |
| `STAGING_APP_DIR must identify this separate physical checkout, not production.` | The directory does not resolve to this staging checkout or resolves to production. Stop; re-establish checkout isolation. |
| `database references must be unambiguous PostgreSQL URLs.` | A database URL is malformed or contains an unsupported identity override. Correct it without putting the value in logs or GitHub. |
| `staging main or auth database name matches production.` | At least one staging database name matches a production database name. Select distinct staging databases and re-verify both pools. |
| `custom staging backup needs PRODUCTION_BACKUP_DIR.` | A custom staging backup directory was set without an explicit production backup location for overlap checks. Supply and verify both paths. |
| `staging backup directory overlaps production or is ambiguous.` | The script cannot prove the staging backup path is separate. Stop and have the operator establish distinct physical paths. |
| `cannot verify staging PM2 registration and checkout.` | The PM2 process is duplicated, malformed, or not bound to the expected staging checkout/runtime. Inspect PM2; do not start another process. |
| `package-lock.json is missing, so the packages CI tested can't be installed.` | The checkout is incomplete or not the reviewed revision. Restore the tracked lockfile through a reviewed change. |
| `npm ci failed. If it says package.json and package-lock.json are out of sync, fix the lockfile in a pull request; don't run npm install on the server.` | The locked dependency install failed or package and lockfile differ. Fix the lockfile in a pull request; do not run `npm install` on the server. |
| `DATABASE_URL is not set (environment or .env). Nothing was migrated or restarted.` | No migration target is configured. Supply the approved target; no migration or restart was performed. |
| `cannot verify a unique PM2 application registration. Check PM2 before migrating.` | PM2 could not confirm a unique matching process entry bound to the selected checkout, executable and interpreter. Inspect the existing registration privately and resolve ambiguity before another attempt. |
| `pg_dump and pg_restore are needed for the backup before migrations. Install the PostgreSQL client tools.` | PostgreSQL client tools are missing. Install the approved tools before retrying; migration has not started. |
| `a migration failed. The app was not restarted; verify the database and old app before retrying.` then `Earlier migrations may have committed. Investigate and follow the approved recovery procedure. The pre-migration backup is <path>` | Stop. Record the migration output privately, verify the database and old app, and follow the recovery decision below before retrying. Do not assume the whole migration set rolled back. |
| `cannot verify PM2 registration after migration. Do not start a second process; inspect PM2 and the backup.` | Migration completed, but process state is ambiguous. Inspect PM2 and the verified backup; do not create another process. |
| `PM2 registration appeared or disappeared after migration. Do not restart or start a replacement; inspect PM2 and the backup.` | The observed registration presence changed during migration. Stop and have the operator verify process state and the recovery point; never auto-start or restart in this case. |
| `PM2 restart failed. No fallback start attempted; inspect PM2 and the backup.` | The existing app restart failed. Inspect the current process and backup; do not start a duplicate process. |
| `PM2 initial start failed. Inspect PM2 and the backup.` | No prior app entry was found, but the new process failed to start. Inspect PM2 and the backup; do not retry blindly. |

The script also stops on a non-zero app build, plugin backend build, `pg_dump`, archive verification, or unexpected shell command. Those failures happen before migration unless the failing operation is itself `npm run db:migrate`.

## Migration 0076 and the compiled role catalogue

Migration 0076's published SQL is unchanged. The safe migration runner wraps its historical backfill with a transaction-scoped table-owner exception when FORCE RLS would otherwise reject the backfill. It holds an exclusive lock, restores the exact pre-existing FORCE state before commit, and rolls the change back on failure. Use the reviewed runner; never manually disable RLS, alter the shipped migration file, grant the app role BYPASSRLS, or skip the migration. If a host has a manually edited migration or an incomplete earlier run, stop and compare the reviewed revision and actual schema/RLS state before continuing.

The build now compiles and validates the workforce catalogue into `dist/roles`. The expected count excludes underscore-prefixed examples. No manual copy from the source tree is required. Boot acceptance must observe the workforce catalogue load line in addition to HTTP health and login; a healthy endpoint alone is not sufficient evidence that workforce roles are active.

## Academy private publication (migration 0094)

The release reviewer must attest the exact approved source checkout with the existing read-only default of `node --experimental-transform-types scripts/attest-academy-publication.ts`. Record the reviewed source commit, manifest SHA-256 and approved/staged counts. The operator independently compares deployed manifest and package files against that trusted receipt. Do not use `--write` on deployment, establish trust by hashing the deployed checkout, or accept a mismatch.

Set the independently reviewed digest as `TITAN_ACADEMY_MANIFEST_SHA256` in the intended application runtime configuration. Missing or mismatched digest leaves the Academy unavailable rather than publishing unverified content. The production deployment path preserves the existing PM2 environment; staging restarts use `--update-env`. For production, confirm the intended app, cwd, interpreter and effective setting, and use a separately authorized environment update if the digest must change. Do not broadly refresh PM2 environment variables or replace secrets.

Before activation, confirm the approved backup and isolated restore, registered migration 0094 and prerequisites, the publication store and restricted tenant-role privileges. Do not grant raw revision or assessor access to PUBLIC or desk_app to work around a failed mount. In isolated staging, first verify that missing digest returns unavailable for the Academy while unrelated app health remains available. Then, with explicitly approved isolated configuration, verify the exact reviewed digest actually mounted, course/revision/placement receipt, restart/replay without duplicate rows, authorized learner access and denial of unassigned, foreign or locked lesson content. Verify that no assessor answer data is exposed. The current approved manifest contains 23 tracks and 759 unique staged lesson files with publication approval; source counts and health responses are not proof of a successful mount or complete learner progression. Record exact staging and receipt results before release. This guide does not authorize a production environment change, mount or deployment.

## Recovery and rollback

`deploy.sh` does not restore a database or roll code back. Preserve the final `.dump` path from the backup message. If migration fails, earlier migrations may already have committed and the old app was not restarted. Hold further deploys, verify the current database and old app, and have the release owner choose a recovery path.

For a restore rehearsal, create a separate empty scratch database, restore the verified archive there with the approved PostgreSQL role, and compare expected records and relationships. Do not restore over production as a first test. The [backup plan](BACKUP_PLAN.md) requires a scratch restore before recovery and notes that a restore has not yet been tested. A production restore needs a verified recovery point, confirmed target, and explicit owner decision.

For a targeted schema rollback instead of restoring the pre-deploy archive, follow [MIGRATION_ROLLBACK.md](MIGRATION_ROLLBACK.md): back up first, apply down files newest-first, and stop at its supported rollback floor. Do not bypass a down migration's dependency refusal or drop business tables by hand. Migrations before 0014 have no down files; recovery below the documented floor requires a suitable backup and an approved restore plan.

After any recovery, repeat the relevant staging acceptance against the exact candidate and record evidence in #473. A successful build, migration, PM2 restart, or archive decode by itself is not a release GO.
## Customer invoice share links: privacy acceptance before live sharing

The path is a bearer credential. Application logs redact `/invoice-view/…`, `/api/public/invoice-view/…` and owner share-link routes, and the page/API use no-store, no-referrer and noindex headers. These application controls do not cover the host's reverse proxy, CDN/WAF, access log, error log or request tracing. Before issuing any live customer link, an authorized operator must configure every ingress/logging layer to omit or redact the **entire request path and query** for the two public prefixes and to omit owner share-link response bodies. Never record Authorization headers, link tokens or full invoice URLs. Use route-specific policy in DirectAdmin-supported HTTPS virtual-host includes; do not overwrite generated vhosts or disable logging for unrelated routes. Validate configuration and reload only under the normal host change procedure.

In isolated staging, use newly generated synthetic links (not real invoices or credentials) and inspect each configured access/error/trace destination for an invented token marker after successful, malformed, expired, revoked, and refused requests, including crawler requests. The marker must not occur; only redacted route/status/timing may be recorded. Verify no redirects, no SEO or analytics payload, no shared caching, no referrer and no payment instruction for paid/void/expired links. Also check the **actual built page's** browser network activity, including the shared HTML stylesheet/font or cached branding icon requests; do not claim zero external traffic until measured. If any log contains a bearer token, stop live share issuance, revoke exposed test or affected links through the authorized invoice workspace, and remediate log access/retention with the operator. No access to production logs or server configuration is implied by this runbook. Record independent staging evidence in #473 before live customer distribution.
