# Rolling back migrations

Written 14 December 2026 for issue #700. This covers the `.down.sql` files in `migrations/`. The everyday way to undo a release is still to restore the backup taken before it (see the deploy path in [DEPLOY_PACK.md](DEPLOY_PACK.md)); down files are for undoing a single schema change on a database where a restore is not wanted.

## The rules

- **Run down files newest first**, in the reverse of the order in `scripts/run-safe-migration.mjs`. Only roll back as far as you need.
- **Each down file is one transaction.** It starts with `BEGIN;` and ends with `COMMIT;`. If any statement fails, nothing in that file is changed. Earlier down files may have committed, so stop after a failed file, inspect the partial rollback state, and follow the reviewed recovery decision; do not assume the whole sequence rolled back. Run them with `psql -v ON_ERROR_STOP=1 -f <file>`.
- **Back up first.** Many down files delete tables and their rows. The header of each file says what it removes.
- **Re-applying is safe.** After a rollback, `npm run db:migrate` brings the database back to the same schema, because every up migration is idempotent.

## The rollback floor

**The lowest supported rollback point is 0015** for the historical chain before the retained security repair. Migration 0014 and everything before it stay.

`0098_approvals_tenant_authority.down.sql` deliberately refuses with SQLSTATE 55000 to retain the approval tenant boundary. **Never skip the refusal in an actual rollback.** Keep the security repair enforced and stop to verify application/schema compatibility or use a separately approved, tested recovery plan. The disposable rollback-floor regression alone probes the exact refusal and unchanged catalog, then tests older downs while retaining 0098; it is not authorization to do so on an existing database.

`0099_api_v1_customer_idempotency_receipts.down.sql` refuses with SQLSTATE 55000 while any creation receipt exists. Disable the customer/property creation routes before any empty-only rollback, retain existing receipts, and stop on refusal; never erase tombstones that prevent duplicate or resurrected customer records.

`0100_api_v1_visit_creation_receipts.down.sql` refuses with SQLSTATE 55000 while any visit creation receipt exists. Disable v1 visit creation before an empty-only rollback and stop on a retained receipt refusal; deleting the tombstones would permit duplicate or resurrected visits.

`0101_asset_fleet_native_integration.down.sql` takes exclusive locks and refuses with SQLSTATE 55000 if any custody, schedule, renewal or associated audit evidence exists. Disable the extension routes before an empty-only rollback and stop on refusal; preserve all historical asset evidence (including configuration that existed before 0101).

Why: the down files for 0046, 0047 and 0048 deliberately keep the business tables, including `service_invoices` and `service_invoice_payments`, so financial history is never deleted by a rollback. After those down files have run, `service_invoices` still has foreign keys into `clients`, `work_orders` and `estimates`, which 0014 created. Dropping 0014's tables would mean deleting or breaking invoice records.

So `0014_workforce_tool_tables.down.sql` checks first. While any table it does not own still has a foreign key or a view on one of its tables, it stops with:

```
0014 down refused, nothing was dropped: other tables still depend on: ...
```

and lists each dependency. Nothing is dropped. On a database that never ran 0046 to 0048 it still works as before.

Migrations before 0014 (`0001` to `0010c`) have no down files and cannot be rolled back.

To go below the floor, restore a backup taken before the migrations you want to undo. Do not drop the invoice tables by hand to get past the check.

## Where it is checked

- `tests/infrastructure/rollback-floor.test.mjs` (every `npm test`): every down file is wrapped in one transaction, and the 0014 check runs before its first `DROP` and covers exactly the tables it drops.
- `scripts/check-rollback-floor.mjs` (CI job "Boot against fresh PostgreSQL"): builds the full chain on a scratch database, checks that the 0014 down refuses and changes nothing, checks the exact retained 0098 refusal and unchanged schema, tests historical downs to the floor while retaining 0098 in scratch only, checks the 0014 refusal again, re-applies, and compares the whole schema (tables, columns, indexes, constraints, policies, grants and views) with the original.

Run it locally against a disposable server:

```
ROLLBACK_PG_DISPOSABLE=true ROLLBACK_PG_URL=postgres://postgres:...@localhost/postgres node scripts/check-rollback-floor.mjs
```

It creates and drops its own scratch database and can create the cluster-wide `desk_app` role. The database named in the URL is not modified, but the server is. Use only an independently verified disposable PostgreSQL instance and clean source checkout, never a production or active staging server even with the flag set. Do not load runtime `.env` or inherit connection-target overrides; verify the endpoint and role isolation independently before running the regression.

When you add a migration with a down file, the check picks it up from the manifest. If a new down file keeps tables that point at older tables, move the floor up, update `ROLLBACK_FLOOR` in the script and this page together.
