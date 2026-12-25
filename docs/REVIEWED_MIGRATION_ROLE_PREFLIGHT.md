# Reviewed migration-role preflight (candidate only)

**Unregistered and not enabled.** The existing reviewed legacy deployment behavior is unchanged. The pure classifier in `scripts/reviewed-migration-role-preflight.mjs` proves only syntactic endpoint equivalence, different decoded login names, matching declared TLS policy and explicit split intent. Its result is not a connection, a role or ownership proof, a paid GO decision, or permission to run a migration.

Never place a trusted owner credential in application dotenv, PM2, the in-app SystemUpdate process, build or backup subprocesses, command-line arguments, logs, or GitHub. A future operator workflow must supply only the appropriate target-specific credential privately. After registering a reviewed split profile there must be no fallback to runtime credentials.

## Prerequisites before any split-profile activation

An authorized DBA must provision a distinct trusted schema/migration owner and restricted runtime login; verify actual session/current users, intended database and cluster identity, and TLS on both connections. Runtime must not be a superuser, BYPASSRLS, CREATEROLE, CREATEDB, a privileged read/write group member, or able to assume the trusted owner role through any membership path.

Confirm the source subscription and proposed epoch tables and definer functions are owned by the trusted role, not runtime. Runtime has reviewed source DML only, no epoch table or column access, schema/table ownership, ALTER or trigger-disable authority. Verify runtime can SET LOCAL ROLE desk_app, without being granted any trusted owner role. Inventory each existing object, ACL and transitional application policy; do not wholesale REASSIGN OWNED or grant broad privilege.

The current runner and server share DATABASE_URL, and historical migrations 0031/0055/0052/0056/0041a/0044/0044a/0061/0070/0075 use current_user as the transitional application policy role. Merely substituting a distinct migration URL is unsafe. Reconcile those exact reviewed role-sensitive replays to the verified runtime identity; preserve true migration-owner current_user checks (including 0074). No global SQL replacement or unverified identity fallback.

## Disposable staging acceptance required before wiring

- Fresh base install as owner and upgrade exact prior schema/data. Run the entire reviewed migration list twice under distinct roles.
- Preserve legacy runtime DML, tenant-scoped CRUD under desk_app, required legacy policy roles and owner function grants. Deny cross-tenant access, epoch reads/writes, ALTER and trigger-disable. Test subscription cancellation/regrant, renewal, rollback and concurrent commits without duplicate grants.
- Compare schema, data, ACL, ownership, function, trigger and RLS inventories around replay. Verify an aborted migration leaves earlier committed data intact and does not restart the app.
- Rehearse a complete backup with separate backup-only authority, restore into an isolated fresh database with explicit owner mapping (the archive uses --no-owner), reapply the full chain twice, then reverify role/data/epoch invariants.
- Prove a future split-mode in-app updater refuses owner-required changes before backups or file swap and never receives an owner credential. Operator deployment is the sole reviewed path. Production PM2 runtime-role change requires a separate approved operation preserving all other environment.
- Do not use current production database or credentials for these tests. Missing or ambiguous role, target, ACL, replay, restore or exact-head evidence holds paid activation and migration registration.

No source deployment or positive paid authorization arises from this classifier. Operator review, role provisioning and verified full-chain compatibility remain separate blockers.
