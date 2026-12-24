# Historical reference — superseded

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [commercial catalogue #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One cleaning-business operating system, native identity and PostgreSQL authority; Learn → Launch → Operate → Expand → Automate → Scale; three scoped portals and five delivery surfaces; 43 customer business roles; five pricing segments; independent zero-hosted Free WordPress plugin. Source inventory, dated evidence and legacy identifiers never authorize current product scope.

This earlier decision/planning note is retained in Git history, not as an active instruction or roadmap. [Original historical record at 2a4c02469a73](https://github.com/Masterleeaus/Titan-Zero/blob/2a4c02469a73970329986457193bc3b6a2a2e6f3/docs/working/owner-decisions-130-132.md). For implementation, use the current architecture and owning open issues. Preserve compatible evidence and exact source identifiers; never recreate retired products, identity or workforce structure.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Owner decisions: #130, #131, #132

Recorded 2026-11-15 by the issue-triage run. Each entry is the choice this repository follows. The owner should confirm it on the issue.

## #132: Database for the boot check

- **Choice:** native PostgreSQL (CI or Docker service), not PGlite.
- **Why:** the migrations use Postgres features that PGlite may not support. A native service is closest to production (`infra/compose.garonhome.yml`).
- **Consequence:** boot-check and tenant-isolation jobs need a real Postgres service. They read `TEST_DATABASE_URL`.
- **Related:** #26.

## #130: Membership table or company_id column

- **Choice:** membership table, `user_company_memberships` (migration `0017_user_company_memberships.sql`).
- **Why:** one user can belong to more than one company. This avoids a second migration later.
- **Status on main:** implemented. The migration is additive and has rollback SQL in its header (`DROP TABLE IF EXISTS user_company_memberships;`). Tests: `tests/infrastructure/user-company-memberships.test.mjs`, `tests/postgres/tenant-postgres-memberships.test.mjs`.
- **Related:** #51.

## #131: Unnumbered `add_missing_columns.sql` migration

- **Choice on main:** the file was removed in commit `dc7b6e3`, which also added migration 0017.
- **Open question for the owner:** the issue asks for a decision and the choice is not yet recorded on the issue. Confirm that removal is final. If the file was needed, it must get a number and a journal entry. It must not be restored unnumbered.
- **Related:** #34.
