# Backup plan (Desk workforce run and audit data)

Status: partly decided. Items marked DECIDED were decided by Jason on 2026-11-03. Everything else is PROPOSED or NOT DECIDED. The daily/off-host schedule and restore rehearsal described here are not certified as implemented. The checked-in deployment script now creates a local pre-migration archive; see the current scope below.

Historical workforce backup state: no daily backup job or restore rehearsal was verified (see `docs/RETENTION_PROPOSAL.md`, section 5). No actual current production backup or restore is established by repository source. The repository now includes a separate disposable-server restore regression; its test coverage is described below.

## Current deployment archive scope (23 December 2026)

[`deploy.sh`](../deploy.sh) creates a private custom-format PostgreSQL archive before migration, verifies its archive catalogue and decodes its contents without restoring it. The default production destination is `$HOME/supercharged-backups`, with an explicit `DEPLOY_BACKUP_DIR` override. This is a **local, one-database, pre-deployment archive**, not the decided daily/off-host routine and not a proven recovery point until a separate restore succeeds. See [current deployment procedure](DEPLOY_PROCEDURE.md) and [release staging](MVP_STAGING_ACCEPTANCE.md). Do not run the deploy script merely to make or inspect a backup: it also builds, migrates and restarts when allowed.

[`scripts/check-backup-restore.mjs`](../scripts/check-backup-restore.mjs) is a disposable PostgreSQL server regression invoked by the PR workflow. It creates two scratch databases, builds the migration chain, seeds synthetic two-company invoice/receipt records, dumps/restores, compares the public schema and table checksums, tests restricted tenant visibility and receipt triggers, and repeats migrations. It requires matching major-version dump/restore tools. Its successful run is a source-level scratch proof, not a restore of the deployed predecessor, an actual existing backup, or the live auth database. The utility creates/drops scratch databases and may create a cluster role: never point it at a production server, even with the disposable flag set. Use only independently verified isolated fixtures with a simple canonical database URL and no target-identity query overrides. Unset inherited PostgreSQL target/service/session overrides (including `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE` and `PGOPTIONS`) so Node and native dump/restore clients cannot select different endpoints. The utility refuses these settings before making any connection. It also refuses a checkout containing root runtime `.env` or `.env.*` files (the tracked `.env.example` template is permitted), because the migration child can load checkout configuration. Use a new, clean disposable source checkout; do not copy existing runtime secrets into it.

Before an existing installation is updated, an authorized operator must establish the actual physical app/runtime locations, effective main and auth database targets, process configuration, backup destination and separately preserved recovery point. Historical VPS paths and process names in installation examples are not proof of the current host. Record only redacted identities/status, not connection strings, credentials or process environment dumps.

- The pre-deployment archive covers `DATABASE_URL` only. A deployment-only `BACKUP_DATABASE_URL` may use a separate authorized backup login, but the script requires the same database target. If `AUTH_DATABASE_URL` is used and points to a different database, separately preserve and rehearse restoration of that database; the single main archive does not cover it. If the two URLs differ only by role, verify they address the same physical database rather than assuming a second one. `AUTH_SECRETS_ISOLATED=true` is currently refused by the native auth resolver pending schema cutover: a separate URL itself is not proof of secret isolation. Do not change these settings just to make backup inspection succeed.
- A logical database archive does not preserve host configuration, deployment artifacts, PM2 registration, external file storage or the separate credential encryption key. Preserve existing server-side `.env`/secret-store configuration securely (including the original `CREDENTIAL_ENCRYPTION_KEY`, JWT/session secret and any separately required auth settings), runtime data and persistent uploads, including actual configured paths for `kyc`, `exports`, `data` and public images/audio, and deployed plugin data. Do not blindly copy ignored build/cache files into a new release or store secrets in its manifest. Do not replace or rotate the encryption key merely because a new checkout is being prepared; existing encrypted MFA/provider credentials may depend on it.
- Confirm the restore target can reproduce required roles, ownership, grants, RLS policies, migration journal and constraints, not merely table contents. Keep restricted runtime roles restricted; a dedicated backup/restore operator must establish required visibility independently. Restore to a separate empty scratch database first, reconcile counts and key business relationships for both databases where applicable, and verify app/auth login and credential decryption with synthetic fixtures or appropriately authorized recovery evidence. Archive decode alone is not a successful restore. Preserve the existing release and pre-update archive until the approved recovery window ends.
- Off-host copies, encryption/access protections, restore testing and retention remain operational requirements, not implied by the local deployment archive. No production restore, overwrite or migration is authorized by this document.

## 1. Decided by Jason (2026-11-03)

- DECIDED: Take a daily full logical dump with `pg_dump` of the production database that holds workforce run and audit data.
- DECIDED: Keep 14 daily copies. (`docs/RETENTION_PROPOSAL.md` Q9, option "14 daily".)
- DECIDED: Store the copies in a second hosting account, controlled by the owner. They are not kept on the same host as the production database. (`docs/RETENTION_PROPOSAL.md` Q10, option "a second hosting account".)

## 2. Not decided (Jason to choose)

- NOT DECIDED: Monthly copies. The proposal kept 12 monthly copies. The 14-daily decision does not mention them, so none are planned until Jason says so.
- NOT DECIDED: Encryption at rest. The proposal says encrypt. No key holder is chosen.
- NOT DECIDED: Point-in-time recovery, if the host supports it.
- NOT DECIDED: Who runs the daily job, and who holds the restore role.
- NOT DECIDED: Restore test cadence. The proposal says a monthly restore into a scratch database.
- NOT DECIDED: Access rules for the second hosting account.

## 3. Restore rules (proposed, not decided)

- Restore only after a test restore in a scratch database.
- Before any restore or change, snapshot the affected run and audit rows. Delete nothing.
- After a restore, compare row counts for each workforce table with the source. List and explain any gaps in audit `seq`.
- Confirm the append-only triggers are present. They come from `DRAFT_workforce_append_only.sql`, which is not applied, so a restored database may not have them.

## 4. Known gaps

- No backup job exists in the code reviewed.
- No deployed predecessor/production backup restore rehearsal has been verified here. The disposable CI utility is distinct.
- Backup copies hold run and audit data, so the second account needs access rules before the first copy is stored.

## 5. Sources

- Jason's decisions, 2026-11-03 (section 1).
- `docs/RETENTION_PROPOSAL.md`, sections 5 and 7 (Q9, Q10).
- `docs/SHADOW_WRITES_DESIGN.md` is not a backup source; it is listed only because the reconciliation check copy is discussed in `docs/AUTO_RECONCILIATION_DESIGN.md`.
