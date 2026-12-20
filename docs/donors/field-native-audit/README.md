# Native Field donor census — #481

Snapshot evidence only; [CAPABILITY_REGISTRY.json](../CAPABILITY_REGISTRY.json) remains authoritative. This is not a second registry or a production activation list.

Destination: `fc701948f29b50e08f321149263b456553d22714` (Masterleeaus/Titan-Zero); donor: `e74cfa4523de1fc33fa7c7b867cc90accecc2923` (Masterleeaus/Titan-Zero-Field-Service-Workforce). Both recursive Git trees returned untruncated. 16203 donor blobs, 9628 destination blobs, 1315 exact donor blob matches anywhere, 38 matching a candidate in a destination active-path prefix (not proof of mounting). All other rows require semantic review. Nested archive contents are not enumerated. No binaries or donor code copied. Public Git metadata only. File paths are current at these pinned commits.

## Full-file coverage
- [files-01.tsv](files-01.tsv): 2200 rows
- [files-02.tsv](files-02.tsv): 2200 rows
- [files-03.tsv](files-03.tsv): 2200 rows
- [files-04.tsv](files-04.tsv): 2200 rows
- [files-05.tsv](files-05.tsv): 2200 rows
- [files-06.tsv](files-06.tsv): 2200 rows
- [files-07.tsv](files-07.tsv): 2200 rows
- [files-08.tsv](files-08.tsv): 803 rows

Comparison precedence: identical Git blob anywhere, exact path with changed content, unique basename, ambiguous basename, no basename. A unique basename is only a search hint, not equivalence. Candidate paths show one exact match (prefer a destination active-path prefix), or one unambiguous path. An ambiguous basename has no nominated destination. Issue hints are initial routing only, not an assignment or permission to expand approved phases. Verify all paths, licenses, imports, real consumers, tests and canonical ownership. Do not count matching donor files or test fixtures as integration. Preserve PostgreSQL/Express, current owner-grant and money-transfer gates, no second runtime. Archive rows are historical review only, including nested archives. Existing stronger controls prevail. No code from private sources included.

| Source group | Files | Exact blobs | Active-path exact hints | No basename | Default issue hint |
|---|---:|---:|---:|---:|---|
| `.dockerignore` | 1 | 0 | 0 | 0 | #481 |
| `.env.example` | 1 | 0 | 0 | 0 | #481 |
| `.github` | 101 | 0 | 0 | 100 | #473 |
| `.gitignore` | 1 | 0 | 0 | 0 | #481 |
| `.titan` | 186 | 0 | 0 | 170 | #481 |
| `AGENTS.md` | 1 | 0 | 0 | 0 | #481 |
| `ai` | 2 | 0 | 0 | 1 | #481 |
| `apps/AGENTS.md` | 1 | 0 | 0 | 0 | #481 |
| `apps/browser` | 1066 | 0 | 0 | 1040 | #476 |
| `apps/desktop` | 2 | 0 | 0 | 2 | #788 |
| `apps/directadmin` | 135 | 0 | 0 | 94 | #637 |
| `apps/llm-plugin` | 44 | 0 | 0 | 31 | #364 |
| `apps/marketing` | 278 | 0 | 0 | 242 | #772 |
| `apps/mobile` | 351 | 1 | 0 | 347 | #788 |
| `apps/pwa` | 17 | 0 | 0 | 11 | #788 |
| `apps/web` | 1504 | 2 | 0 | 1180 | #614 |
| `archive` | 8285 | 928 | 5 | 6025 | #481 |
| `CLAUDE.md` | 1 | 0 | 0 | 0 | #481 |
| `CONTRIBUTING.md` | 1 | 0 | 0 | 1 | #481 |
| `db` | 252 | 0 | 0 | 252 | #51 |
| `docs` | 372 | 0 | 0 | 361 | #481 |
| `infra` | 6 | 0 | 0 | 6 | #473 |
| `package.json` | 1 | 0 | 0 | 0 | #481 |
| `packages/AGENTS.md` | 1 | 0 | 0 | 0 | #481 |
| `packages/business-services` | 5 | 5 | 0 | 0 | #1113 |
| `packages/deployment` | 5 | 0 | 0 | 5 | #473 |
| `packages/domain` | 140 | 0 | 0 | 126 | #629 |
| `packages/email-templates` | 16 | 0 | 0 | 12 | #318 |
| `packages/inventory` | 10 | 0 | 0 | 10 | #928 |
| `packages/log` | 6 | 0 | 0 | 2 | #473 |
| `packages/modules` | 1 | 0 | 0 | 1 | #481 |
| `packages/money` | 6 | 0 | 0 | 3 | #927 |
| `packages/observability` | 6 | 0 | 0 | 5 | #473 |
| `packages/offline` | 25 | 25 | 0 | 0 | #794 |
| `packages/onboarding` | 22 | 0 | 0 | 20 | #733 |
| `packages/provenance` | 5 | 0 | 0 | 5 | #920 |
| `packages/revenue-journey` | 15 | 15 | 15 | 0 | #1113 |
| `packages/runtime` | 144 | 144 | 10 | 0 | #710 |
| `packages/settings` | 49 | 0 | 0 | 48 | #733 |
| `packages/storage` | 30 | 30 | 0 | 0 | #51 |
| `packages/titan-platform` | 2172 | 79 | 8 | 1820 | #481 |
| `packages/titan-runtime` | 199 | 0 | 0 | 120 | #710 |
| `packages/tools` | 48 | 48 | 0 | 0 | #364 |
| `packages/workforce` | 171 | 0 | 0 | 165 | #489 |
| `playwright.config.ts` | 1 | 0 | 0 | 1 | #481 |
| `pnpm-lock.yaml` | 1 | 0 | 0 | 1 | #481 |
| `pnpm-workspace.yaml` | 1 | 0 | 0 | 1 | #481 |
| `README.md` | 1 | 0 | 0 | 0 | #481 |
| `roadmap` | 59 | 0 | 0 | 58 | #481 |
| `scripts` | 63 | 0 | 0 | 61 | #473 |
| `SECURITY.md` | 1 | 0 | 0 | 0 | #481 |
| `services/AGENTS.md` | 1 | 0 | 0 | 0 | #481 |
| `services/worker` | 62 | 0 | 0 | 26 | #196 |
| `services/workforce` | 31 | 31 | 0 | 0 | #710 |
| `tests` | 245 | 0 | 0 | 245 | #481 |
| `tools` | 19 | 0 | 0 | 17 | #481 |
| `work` | 1 | 0 | 0 | 0 | #481 |
| `workforce` | 7 | 7 | 0 | 0 | #481 |
| `workspaces` | 25 | 0 | 0 | 21 | #481 |

## Cross-domain implementation order and existing owners
- Core business, booking, quotes/invoices/payment, job lifecycle, dispatch and data: #629 #630 #684 #706 #927 #1113. Compare apps/web routes and packages/domain, business-services, money, revenue-journey and storage; reuse existing canonical business services; never create parallel records.
- Workforce/AI: #474 #489 #710 #920 #931 #958 #966; inspect hierarchy, capacity, delegation, context, lifecycle, evidence and authority. All 144 runtime files and all 31 hosted workforce files have exact destination copies, predominantly reference-only. Do not re-import these as if missing. Check mount, policy and test coverage; 20 distinct verified outcomes and 30 supervised days + owner grant remain mandatory.
- Security, data, operations/recovery: #51 #471 #196 #473 #859 #932. Adapt storage and auth contracts without replacing canonical data authority. Compare migrations, CI and recovery tests; no production deployment.
- Cleaning and QA: #631 #800 #1118 #1119 #722. Source verticals/cleaning and business-standards, evidence and job packs. Other verticals remain donor-only.
- Customer, commercial, communication: #801 #868 #318 #476 #772 #927; compare retention, connector, quote and reconciliation logic.
- Interfaces and channels: #614 #1098 #788 #794 #364; compare web UI, native mobile, offline, LLM tools, PWA, browser and DirectAdmin adapters. React/Vite and canonical roles remain; desktop/marketing/DirectAdmin/other product surfaces not automatically approved.
- Intelligence: #735 #736 #737 #738 #921 #922 #930; compare planning, signals, memory, forecasts, evaluations. Correct donor forecast calibration before use; no automatic authority.

## Acceptance and status
This pass enumerates tracked blobs and produces search candidates, not a semantic function-by-function comparison. Each owning issue must review candidates, write disposition against the existing capability registry, test actual callers and produce an independently reviewed PR. Preserve all approved phase and commercial/security gates. No test execution or production activation is claimed. Re-run this comparison on newer pinned heads before each integration batch.
