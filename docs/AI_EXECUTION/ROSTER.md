> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

# Issue and PR claims

Use [START_HERE.md](../../START_HERE.md) for the workflow. The owning issue or PR is the live claim record. [Roster #654](https://github.com/Masterleeaus/Titan-Zero/issues/654) is optional visibility, not an assignment system, source of permission or approval gate. There are no fixed provider/account lanes.

Post one claim where the work lives:

```yaml
session: provider-account-unique-session
issue: 629
slice: one coherent outcome
branch: agent/example/slice
paths: [exact/path]
dependencies: [PR or issue]
started_utc: ISO-8601
expires_utc: ISO-8601 (start + 3 hours)
tests: planned commands
```

Recheck the issue, affected PRs and branch activity before editing. A comment is not an atomic lock: keep one live writer per affected path/contract. Resolve overlap directly, narrow scope, review independently or take another ready issue. Only the contested paths wait.

Update or release the claim on the same issue/PR with exact head, tests/results and next action. Renew only after rechecking overlap, with fresh progress and a new UTC expiry. When a task completes or its claim expires, remove that entry from the snapshot if it was listed; keep the underlying issue, PR, branch and evidence. Expiry is not permission to overwrite live work. Use [#636](https://github.com/Masterleeaus/Titan-Zero/issues/636) only for dependencies that span issues or contributors.
