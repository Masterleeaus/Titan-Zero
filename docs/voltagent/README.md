> **Current architecture:** [master roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615) and [final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md). Titan Zero is the cleaning-industry business operating system (Learn, Launch, Operate, Expand, Automate, Scale): one native app, one company, records and AI workforce runtime, three portals (Business, Field, Customer), the independent Free Scheduling & Enquiries Manager plugin, and the five public segments in #707. Older names and donor material below are reference evidence, not products or scope.

# VoltAgent integration

Status: index for the VoltAgent work in `server/integrations/voltagent/`. It describes what the code does today. Where this file and the code differ, the code is right. Owner: issue #390.

## Flags

Every flag is OFF unless its environment variable is exactly `true` (`server/integrations/voltagent/flags.ts`).

| Environment variable | Flag |
| --- | --- |
| `VOLTAGENT_AGENTS_ENABLED` | agentsEnabled |
| `VOLTAGENT_WORKFLOWS_ENABLED` | workflowsEnabled |
| `VOLTAGENT_RAG_ENABLED` | ragEnabled |
| `VOLTAGENT_PGVECTOR_ENABLED` | pgvectorEnabled |
| `VOLTAGENT_RERANK_ENABLED` | rerankEnabled |
| `VOLTAGENT_TELEMETRY_ENABLED` | telemetryEnabled |
| `VOLTAGENT_EVALS_ENABLED` | evalsEnabled |
| `VOLTAGENT_MCP_ENABLED` | mcpEnabled |
| `VOLTAGENT_VOICE_ENABLED` | voiceEnabled |

Nothing mounts a route from these flags yet.

## VoltOps guard

`VOLTAGENT_PUBLIC_KEY` and `VOLTAGENT_SECRET_KEY` must be unset. `assertNoVoltOpsKeys` (`server/integrations/voltagent/guard.ts`) throws at boot if either is set.

## Modules

| Path | What it does | Workstream | Mounted |
| --- | --- | --- | --- |
| `agents/bridge.ts`, `agents/voltagent-tools.ts` | Agent bridge: allowlisted registry tools, every call through `engine.callTool`; strict argument schemas | W1 (#375) | No |
| `workflows/approval-flow.ts`, `workflows/approval-step.ts` | Approval waits as suspend and resume, bound to the approved tool and params hash | W2 (#376) | No |
| `workflows/flow-automation-pilot.ts` | One flow-automation flow run step by step through approval waits | W2 (#376) | No |
| `model/adapter.ts`, `model/chat-provider.ts` | Model adapter and chat provider | W3 | No |
| `rag/chunker.ts`, `rag/knowledge-port.ts`, `rag/vector-store.ts`, `rag/retrieval-adapter.ts`, `rag/governance.ts` | RAG chunking, ports, retrieval adapter and chunk governance | W4 (#378) | No |
| `vector-pg/pg-vector-store.ts`, `vector-pg/sql.ts` | pgvector store with an HNSW index (Gate G7) | W5 (#379) | No |
| `rerank/cohere-reranker.ts` | Cohere reranker | W6 (#380) | No |
| `evals/adapter.ts`, `evals/scorers.ts` | Eval score mapping and scorers | W8 (#382) | No |
| `mcp/tools.ts` | Internal MCP registry: read tools only; write tools need an approval | W9 (#383) | No |
| `mcp/read-tools.ts` | First read tools (pending approvals, connector health, agent roster) and the single-use approval check | W9 (#383) | No |
| `mcp/route.ts` | Internal JSON-RPC route for the MCP registry at /api/internal/mcp, admin only | W9 (#383) | No |
| `mcp/mount.ts` | Mounts the internal MCP route only when VOLTAGENT_MCP_ENABLED is on | W9 (#383) | No |
| `guardrails/adapter.ts`, `citations/adapter.ts` | Guardrails (fail closed) and citations | W10 (#384) | No |
| `voice/spike.ts` | Voice spike | W11 (#385) | No |
| `flags.ts`, `guard.ts` | Flags (all off) and the VoltOps key guard, run from `server/pre-boot.ts` | Foundation (#393) | Guard only |

Telemetry for W7 (#381) lives in `server/infrastructure/telemetry/` (`spans.ts`, `receipt.ts`, `run-telemetry.ts`, `telemetry-redact.ts`, `otel.ts`).

"No" means no route or boot path reaches the module. Tests cover the modules directly.

## Gates

| Gate | What it checks | Where |
| --- | --- | --- |
| R1 licence (#388) | No `/ee/` paths or `@mastra` imports, attribution present, NOTICE lists every source file, provenance scan | CI job `licence-gate`; `tests/integrations/voltagent/licence-gate.test.mjs`, `provenance.test.mjs` |
| G5 security (#389) | Tenancy, secrets, redaction and approval bypass in W1, W2, W9 | `docs/security/VOLTAGENT_G5_REVIEW.md` |
| G7 plan (#379) | The HNSW index is used for vector search | CI job `voltagent-pgvector` |

## Migrations

`migrations/candidates/voltagent_0001_runs_evals.sql` is a candidate (W12, #386). It is not applied. CI applies it to a clean PostgreSQL database and checks tenant isolation in the `voltagent-pgvector` job (`tests/integrations/voltagent/storage-candidates-pg.test.mjs`). Promotion needs review in the staging rollout (#392).

## Licence

See `docs/mastra-attribution.md`. The licence gate is `npm run check:licence`.

## Tests

`tests/integrations/voltagent/` holds the module tests. `tests/docs/voltagent-docs.test.mjs` checks that this index lists every flag and that its links resolve.
