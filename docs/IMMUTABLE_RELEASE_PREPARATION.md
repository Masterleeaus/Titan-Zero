# Immutable release preparation and promotion gate

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native application and release, native identity and PostgreSQL; titanzero.io public marketing, titanzero.pro authenticated app. The integrated Titan Zero landing pages are the launch target; the separate website repository is a content/image donor, not a required launch deployment. Verify actual hostname routing on staging; do not infer server state.

This is a preparation and rollback design, **not a production activation or an approved host configuration**. It supplements [DEPLOY_PROCEDURE.md](DEPLOY_PROCEDURE.md), which remains the checked-in in-place deployment path. An isolated mounted recovery drill demonstrated that removing an old build's public directory can leave HTTP health at 200 while the home page and an existing hashed asset return 404. Vite empties its output directory, and the running server reads that directory per request. In-place npm installation and plugin compilation also replace runtime files. A running PM2 process therefore does not prove the old release is still serving its original assets after a failed build or backup.

Until the actual host has an independently verified immutable promotion workflow, use an approved maintenance window for in-place deployments, preserve the old release and recovery point, and do not promise uninterrupted availability or automatic rollback.

## Prepare without touching the active release

The operator first identifies the real active physical checkout, exact PM2 application name, and full reviewed commit SHA. Verify independently that the correct service account and PM2_HOME refer to an already-running PM2 daemon before using this command: the PM2 CLI can start a daemon when none exists, so an absent/unverified daemon is not a read-only preparation prerequisite. Do not run preparation until this is confirmed. Coordinate with the host operator so no process registration or switch can race the candidate build. Obtain a **new, separate, clean checkout** of that SHA. It must not contain .env files, existing build outputs, local ignored data, installed dependencies, or tracked symlinks. Do not point it at the active release or put one release directory inside the other.

From the reviewed checkout, run this preparation command with actual verified paths substituted:

```sh
node scripts/prepare-release-candidate.mjs \
  --active /verified/path/to/active-release \
  --candidate /verified/path/to/new-clean-release \
  --sha <full-reviewed-commit-sha> \
  --pm2-name <verified-application-name>
```

The command uses only the PM2 registry-list operation (on the already-running daemon) without printing process environment values, verifies the selected application has the expected active working directory and no registered app has a working directory or entry point overlapping the candidate, checks the candidate's actual physical path and Git identity, and builds only inside the candidate. It does not inherit database, backup, model or signing secrets into build steps. It runs locked dependency installation, app build and plugin backend build; rechecks the PM2 registration; and writes private `release-candidate.json` evidence for the reviewed SHA/version, static/server/role package, and generated backend JavaScript. It does not back up, migrate, restart, reconfigure, switch symlinks or activate anything. A failed preparation must be inspected or discarded by the operator, never copied onto the active release.

Before any authorized switch, rerun the exact same command with `--verify-only` appended. On the independently verified existing daemon this performs only registry and file reads. It checks the active registry, candidate commit, normal Git index flags, clean tracked source, classified ignored build roots/files and manifest hashes. An ignored environment or runtime file added after preparation is refused; the candidate must be prepared again if its build inventory changes. Git inspection ignores inherited Git index/worktree overrides. Build output mutations or a missing file are refused. The manifest is local integrity evidence, not cryptographic CI provenance or a hash of file contents inside installed dependency roots; preserve the lockfile, reviewed commit and CI artifact identity. Build and test release candidates on a separate host or resource-isolated checkout if CPU or memory contention could affect the live app.

## Separate authorization for production promotion

Preparation success alone does not authorize an activation. The release owner and host operator must verify all of the following before moving traffic:

1. Exact candidate CI and mounted staging acceptance are green, including native auth and tenant scoping, signed plugin connection, the workflow gates, and payment controls. Optional sale gates stay off until separately approved.
2. The previous release, its dependencies and compiled assets are preserved intact, and the new checkout has independently verified runtime data/configuration paths (uploads, public assets, persistent plugin data and secrets). Do not copy an old runtime directory blindly or place secrets in release artifacts.
3. A complete, decoded pre-migration database backup exists with required RLS visibility; recovery has been rehearsed in a separate scratch database. Migration identity/ownership and forward/backward schema compatibility are verified. Do not assume that old code can run on a migrated schema.
4. The approved actual PM2 registration or equivalent orchestrator identifies the candidate working directory and entry point. Merely running `pm2 restart` by name can restart the old working directory. Do not issue generic process replacement or reverse-proxy commands without verifying how this host manages them. The host operator must prepare a host-specific switch and inverse switch, preserving the old application registration/artifacts and avoiding duplicate workers.
5. Hold duplicate scheduler/external-effect execution during the switch. Verify all required local endpoints, actual static assets, real login/tenant scope, the workforce catalogue loaded line, and canonical public HTTPS/proxy behavior after activation. A health 200 alone is insufficient. Verify the app domain and marketing domain remain separately routed.

### Rollback decision

- **Before migration:** failed preparation does not change the old release or database. Continue serving the old release.
- **After migration, before activation:** the old release may no longer be schema-compatible. Hold further changes, inspect the migration outcome and backup, and use only the approved recovery path. Do not silently restart the previous code.
- **After activation:** if the new release fails, preserve diagnostic evidence and stop new external effects. Revert the process/traffic switch only when the old release is known compatible with current schema. Otherwise the owner must approve the tested reverse-migration or restore plan; never restore production as the first test. Keep both release directories and the pre-migration archive until post-release acceptance and retention policy permit cleanup.

## Container boundary

The runtime Docker image carries the reviewed VERSION file, not merely the API's fallback version. The existing Docker smoke test pre-migrates a disposable external database and starts an immutable runtime container; it is not evidence that that image can self-update its database. The runtime image does not currently contain the complete migration runner/SQL or host deploy tooling. Run migrations as a reviewed separate operator/one-shot release action from the exact candidate, with appropriate database authority and backup, before container promotion. Do not invoke in-app system updates as a substitute for this process. Adding a separately tested immutable migration image or job is a further release task, not accomplished by copying a few SQL files into the runtime image.
