# Login secrets: handoff for the `auth` schema migration (#471 phase 5)

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

Status: this PR is a refactor in the legacy layout only. It is not credential isolation, and #471 stays
open. It routes every login secret through one module so the move can be done in one place later. The
database side (schema, role, tables, copy, drop) is for the migration owner (ChatGPT account, per
docs/AI_EXECUTION/README.md), with Claude account 1 reviewing. Nothing here has been applied to any
database.

## Current startup safety gate

The credential store still uses the legacy layout. A different connection URL does not demonstrate
a separate restricted role or a protected schema. Until the cutover and privilege verification
land, startup refuses `AUTH_SECRETS_ISOLATED=true`, including when a different auth URL is supplied.
Malformed values also fail closed. Shared and separate-connection legacy modes remain available
with the flag unset or explicitly false. This is a configuration safety guard, not completed
credential isolation. Do not enable isolated mode until its actual layout and role checks exist.

## Restricted business-role boundary (0071)

The forward migration removes direct table and column privileges on legacy OTP,
refresh, two-step and invitation credential tables from PUBLIC and desk_app, and
checks effective privileges including inherited grants and users.password. The
legacy auth connection and data remain unchanged. A broader inherited grant
fails the migration rather than silently weakening the boundary. Earlier
migrations regrant legacy permissions during a full runner replay, so apply
with business traffic quiesced until the final boundary is restored. Rollback
restores only the known earlier OTP/refresh table grants, and requires explicit
operator review. This does not isolate the privileged main pool or complete
the auth schema cutover.

## Before any cutover (required)

None of these are done by this PR. All must be in place before production reads secrets from `auth`:

1. A dedicated restricted role (`auth_login`) that owns nothing else, can reach only the `auth` tables, and
   is not the main app role.
2. `AUTH_SECRETS_ISOLATED=true` in that environment. With it set, start-up fails when `AUTH_DATABASE_URL`
   is missing or equals `DATABASE_URL`, so there is no fallback to the main pool (guard and tests are in
   this PR: `server/auth/auth-pool-mode.ts`).
3. A migration and copy step with a check that every password hash, unexpired code and valid refresh
   token matches the old row.
4. Tests proving `desk_app` gets "permission denied" reading every secret table.

## What this PR already does

- Every login secret the auth routes use goes through `server/auth/credential-store.ts`. The routes no
  longer touch `users.password`, `otp_verifications` or `refresh_tokens` directly.
- The store runs on `authPool` from `server/db.ts`. When `AUTH_DATABASE_URL` is set, that is a separate
  connection (max 5). When it is not set, it is the main pool, so production behaves exactly as before,
  unless `AUTH_SECRETS_ISOLATED=true`, which refuses that fallback.
- Isolated mode is deliberately blocked until the restricted schema and privilege tests are ready.
- The store is in "legacy" layout: it reads and writes the tables the secrets live in today. The table and
  column names are in one block, `LEGACY_LAYOUT`.
- Times are written and read as UTC regardless of the connection's time zone (tested in three zones).

## Where each secret lives today

| Secret | Table and column | Read by | Written by |
| --- | --- | --- | --- |
| Password hash (bcrypt) | `users.password` (text, NOT NULL) | login, change password, delete account | register, admin create user (2 places), password reset, change password, installer |
| Emailed codes (sign-up and reset) | `otp_verifications.otp_code` (keyed hash), then the reset token's hash | sign-up and reset verify, reset, register | sign-up and reset send, verify |
| Refresh tokens | `refresh_tokens.token` (sha256) | refresh | register, login, switch company, logout, revoke all, admin prune |
| Two-step secret | `user_two_step.secret_encrypted` | two-step verify (PR #638) | two-step enrol |
| Two-step backup codes | `user_two_step_backup_codes.code_hash` | two-step verify | two-step enrol |
| Two-step challenge tokens | `two_step_challenges.token_hash` | two-step verify | login when two-step is on |
| Invite tokens | `company_invitations.token_hash` | accept invite (PR #635) | send invite |

User rows are also created with a password hash outside the auth routes, in
`server/routes/admin/users-routes.ts` and the installer in `server/routes/public-routes.ts`. Those still
write `users.password` directly. The copy step below covers them with a trigger until the drop.

## Migration steps asked for

Each step is its own migration with a down file, and each lands in a separate PR.

### Step A: schema, role and tables (copy)

1. `CREATE SCHEMA auth`.
2. A login role, for example `auth_login` (NOLOGIN, NOSUPERUSER, NOBYPASSRLS), granted USAGE on `auth` and
   SELECT, INSERT, UPDATE, DELETE on its tables. Production gives a login user this role and puts that
   user's connection string in `AUTH_DATABASE_URL`; the migration does not create a login user or password.
3. `REVOKE ALL ON SCHEMA auth FROM PUBLIC` and from `desk_app`. Also set default privileges in `auth` so
   new tables are not readable by `desk_app`.
   The user in `DATABASE_URL` must not own the `auth` schema or its tables and must not be a superuser,
   since an owner or superuser can always read them. If production's main user owns everything today, that
   is a production setting for the owner to change; the migration should say so, not change it.
4. Tables, same columns and types as today so the store's SQL changes only in its table names:
   - `auth.user_passwords (user_id varchar PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE, password_hash text NOT NULL, updated_at timestamp DEFAULT now())`
   - `auth.otp_verifications` with today's columns
   - `auth.refresh_tokens` with today's columns, indexes on user_id and expires_at, unique token
   - The three two-step tables and the invite token hash (see "Two-step and invites" below).
5. Copy today's rows into the new tables (`INSERT ... SELECT`, idempotent on the primary keys).
6. Mirror triggers on `public.users`, `public.otp_verifications` and `public.refresh_tokens` so writes that
   still go to the old place (the two user-creation paths above, and any deploy still on the old code) land
   in the new tables too. The triggers are `SECURITY DEFINER`, owned by the migration owner.

Down: drop the triggers, the `auth` tables, the role and the schema. The old tables are untouched, so login
keeps working.

### Step B: switch reads (code)

Claude account 1 adds an `AUTH_LAYOUT` next to `LEGACY_LAYOUT` and a setting to choose it, then turns it on
once step A is in every environment. At that point `afterUserCreated` writes `auth.user_passwords`, and
`setPasswordHash` still bumps `public.users.updated_at`. All refresh tokens issued before the switch are
ended once (users sign in again), as the plan's cutover rule says.

### Step C: drop the old copies

Only after step B has run cleanly:
1. `ALTER TABLE public.users ALTER COLUMN password DROP NOT NULL`, then the two user-creation paths stop
   writing it, then drop the column.
2. Drop the mirror triggers and the old `public.otp_verifications` and `public.refresh_tokens`.
3. `shared/schema.ts` loses the old definitions in the same PR.

Down: recreate the columns and tables and copy back from `auth`.

## Two-step and invites

- The two-step tables arrive in PR #638 and the invite table in PR #635. The company registry that used
  to be #641 is now part of #635 (`0041a_company_registry`). If those land first, step A moves the three two-step tables into `auth` whole
  (`ALTER TABLE ... SET SCHEMA auth`), since they hold nothing else.
- For invites, only `token_hash` is a secret; the rest is business data the company admin screens list. Keep
  `company_invitations` in `public` and move the hash to `auth.invitation_tokens (invitation_id, token_hash)`,
  or leave it and note why. The owner decides.

## Tests asked for with step A

- `desk_app` gets "permission denied" on `SELECT` from every `auth` table.
- `auth_login` can read and write them, and cannot read business tables it was not granted.
- After the copy, every password hash, unexpired code and valid refresh token matches the old row.
- Down file returns the database to its state before step A.
- `tests/postgres/tenant-postgres-credential-store.test.mjs` passes against the new tables once the store
  has its auth layout.
