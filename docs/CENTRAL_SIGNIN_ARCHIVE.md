# Central sign-in archive: access, retrieval and deletion

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One native application and release, native identity and PostgreSQL; titanzero.io public marketing, titanzero.pro authenticated app. The integrated Titan Zero landing pages are the launch target; the separate website repository is a content/image donor, not a required launch deployment. Verify actual hostname routing on staging; do not infer server state.

> **Historical source/evidence only.** This file records a prior implementation or package; it does not authorize deployment or revive the previous product. Current product scope is [here](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md); use START_HERE and #473 for current release work.

Migration `0039_drop_central_signin.sql` (issue #471, PR #625) copies every row of the old Titan Central
sign-in tables into two archive tables before dropping them:

- `central_signin_archive`: one JSON row per archived source row (`source_table`, `row_data`, `archived_at`).
- `central_signin_archive_runs`: the count found and the count copied, per source table, for each run.

They hold historical identity data only: Central issuer and subject, company id and user id for each old link,
plus expired sign-in nonces and pending-login state. No app code reads them. Nobody signs in through Central
any more.

## Who can read them

Only the table owner, which is the role that ran the migration (the migration or database operator role).
0039 makes sure of this:

- `REVOKE ALL` from `PUBLIC` and from `desk_app` by name.
- `REVOKE ALL` from any other role that holds a grant on either table or on `central_signin_archive_id_seq`,
  including grants handed out by `ALTER DEFAULT PRIVILEGES`.
- Row level security is on with no policy. A role that is granted access later by mistake still reads no
  rows. The owner is not affected, so the rollback can still restore from the archive.

`tests/postgres/tenant-postgres-central-signin-archive.test.mjs` proves that `desk_app` cannot read either
table, even after a default-privileges grant and a later direct grant, while the owner reads every row.

Do not grant the app role, a reporting role or a support role access to these tables.

## Authorised retrieval

Read the archive only for one of these reasons:

1. Rolling back 0039 with `0039_drop_central_signin.down.sql`.
2. Answering a specific question about a past Central link (for example a support or security review), with
   the owner's approval recorded in the issue or change ticket first.

How:

- Connect as the migration owner role. Do not add a grant to another role to make this easier.
- Select only what the question needs, for example:
  `SELECT row_data FROM central_signin_archive WHERE source_table = 'desk_central_identity_links' AND row_data->>'user_id' = '<user id>';`
- Do not copy rows out of the database. If an extract is unavoidable, keep it with the ticket and delete it
  when the ticket closes.
- Note in the ticket who read the archive, when, and why.

## Retention and deletion

Period: **30 days after 0039 ran** (the `archived_at` date), chosen by the owner on 14 December 2026. That
leaves time to roll back the removal of Central sign-in if something was missed, and nothing else needs these
rows.

After the period, the operator deletes the archive as the owner role:

```sql
BEGIN;
DELETE FROM central_signin_archive WHERE archived_at < now() - interval '30 days';
DELETE FROM central_signin_archive_runs WHERE archived_at < now() - interval '30 days';
COMMIT;
```

Once both tables are empty and no rollback of 0039 is planned, they may be dropped by hand. After deletion,
`0039_drop_central_signin.down.sql` can still recreate the Central tables, but there are no rows left to
restore. Record the deletion date in the issue.

The deletion is not automated, and no scheduled job touches these tables.
