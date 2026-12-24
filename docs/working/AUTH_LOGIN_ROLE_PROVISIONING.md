# auth_login role: provisioning (#648, under #471 phase 5)

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

Migration `0074_auth_login_restricted_role` creates the `auth_login` role. It is NOLOGIN and holds no
password. Nothing in the repository contains a credential for it.

## What the migration grants

| Object | Privilege |
| --- | --- |
| `public.otp_verifications` | SELECT, INSERT, UPDATE, DELETE, plus policy `auth_login_credential_access` |
| `public.refresh_tokens` | SELECT, INSERT, UPDATE, DELETE, plus policy `auth_login_credential_access` |
| `public.users` | SELECT on `id, email, password`; UPDATE on `password, updated_at` |

Everything else is denied by default. `auth_login` is NOSUPERUSER, NOBYPASSRLS, NOCREATEDB,
NOCREATEROLE, NOREPLICATION. The migration fails if an existing `auth_login` is more powerful than
that, or if `desk_app` is a member of it or it of `desk_app`.

The row policy on `otp_verifications` and `refresh_tokens` compares each row's `company_id` with the
session setting `app.company_id`, the same setting the tenant RLS migrations use. Owner decision (#648):
the login path must set that context before it reads or writes these tables. Until it does, the policy
matches no rows, so login fails closed. The policy is scoped to `auth_login`. It is not BYPASSRLS, and
`desk_app` keeps its tenant policy and the 0071 restrictions.

Login path requirement: in the same transaction, before any query on `otp_verifications`,
`refresh_tokens` or `users`, run `SELECT set_config('app.company_id', $1, true)` with the company id.
Do this before the first query on these tables, and do it on every connection the store uses.

## Provisioning (operator, once per environment)

Run as the owner role on the target database. Do not paste the password into a shell command or into
this repository.

1. Apply migration 0074 with the normal safe runner (`scripts/run-safe-migration.mjs`); it runs after 0071 through 0073.
2. Export the password from your secret manager into the environment, for example
   `export AUTH_LOGIN_PASSWORD=...` in the session. Do not write it to a file in the repo.
3. Create the login user and set its password from the environment (psql 15 or newer):

```sh
psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
\getenv auth_pw AUTH_LOGIN_PASSWORD
CREATE USER titan_auth LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE IN ROLE auth_login;
ALTER USER titan_auth PASSWORD :'auth_pw';
SQL
```

4. Set `AUTH_DATABASE_URL` to the `titan_auth` connection string, with the password read from
   `AUTH_LOGIN_PASSWORD` by the deployment environment. Keep it different from `DATABASE_URL`.
5. Check the boundary as `titan_auth`: with `app.company_id` set, it can select from `otp_verifications`,
   `refresh_tokens` and `users(id, email, password)`, and gets permission denied on any other users column
   or business table. Without `app.company_id` it sees no rows in the two credential tables.
   Check as `desk_app` that it still gets permission denied on the same credential tables.

Rotate the login password by repeating step 3 with a new value. Remove access by dropping the
`titan_auth` user after the store has moved to another login.

## Rollback

`0074_auth_login_restricted_role.down.sql` drops the policies and grants but leaves the empty
cluster-wide `auth_login` capability role in place, since another database may depend on it. It
fails if any login user is still a member, so revoke those memberships first. It does not change
the 0071 `desk_app` restrictions.

## Not in this change

- `AUTH_SECRETS_ISOLATED` stays unset until the auth schema move (Step A of
  `docs/working/AUTH_SCHEMA_HANDOFF.md`) is done and tested. `server/auth/auth-pool-mode.ts` is unchanged.
- Two-step and invitation tables are not granted yet. Add them with their store code.
- Login path context: the store code that sets `app.company_id` lands with the auth move. Until then,
  the policy is enforced by the database for the `titan_auth` role only, and nothing in this change
  sets the context. Decided by the owner (#648): the login path sets context first, not an open policy.
