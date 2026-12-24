# Workforce source inventory

This lists every package that was inside the workforce zips, what was kept, where it now lives and what it is for.
`inventory.json` holds the same list with file counts, sizes and the sha256 of each inner zip.

## Where the files came from

| Archive (removed from the tree) | sha256 |
| --- | --- |
| `Workforce-Source/Titan-Zero-AI-Assistant-and-Runtime.zip` | `d84214cffaee57fd49afacbb88b65dfca7dbc39a912dddf56ce15407a8f7e651` |
| `Workforce-Source/Titan-Zero-AI-Team-and-Departmental-Donors.zip` | `eb0c27bb8f433d0b1a4f0808027bf35389b96c9c3e1a34ed442fbfe007256ce5` |
| `Workforce-Source/Titan-Zero-Workforce-Source-Files.zip` | `a994cdd515fca342f8de43eb4cc077d2d0e32cea990538f4b1ab63e2a4cea68a` |
| `source/Workforce/Titan-Zero-Workforce-Source-Files.zip` | `a994cdd515fca342f8de43eb4cc077d2d0e32cea990538f4b1ab63e2a4cea68a (identical copy)` |

The archives are removed so the no-committed-artifacts check passes. Every file in them can still be restored from commit
`871943fc6f113ff698ec4822fe6d6ae03137f8d2`, for example:

```sh
git show 871943fc6f113ff698ec4822fe6d6ae03137f8d2:Workforce-Source/Titan-Zero-AI-Team-and-Departmental-Donors.zip > /tmp/teams.zip
```

Unpack into a new, empty folder outside the repo. Do not run scripts from these packages.

## Verdicts

- **use**: language-neutral definitions (JSON) the app can read or turn into TypeScript as they are.
- **port**: the newest copy of a PHP engine that holds logic the Assistant or the three MVP teams need. Kept as reference source to port into TypeScript, never run as is.
- **later**: unique and possibly useful after MVP. Not kept in the tree; restore from the commit above when its issue starts.
- **drop**: an older or duplicate copy of something kept, third-party code, binary lineage blobs, or private records.

Totals: 3 use, 15 port, 25 later, 67 drop (110 packages and loose items).

## What was left out of kept packages

Even in kept packages these were not copied: `vendor/`, `node_modules/`, build output, compatibility and legacy-source donors, MagicAI feature modules, host install patches and rollback notes, Python helper scripts, images and binaries, SQL dumps, `.env` files and any file over 2 MB. All of it is still in the commit above.

## Use

| Package | Files in zip | Kept at | What it is for |
| --- | --- | --- | --- |
| Titan-AI-Workforce-Step03-Tenant-Isolation-Rules-FROZEN-CUMULATIVE | 16 | `Workforce-Source/definitions/workforce-rules` | Frozen product definition, authority hierarchy and tenant isolation rules. Cumulative: includes Steps 01 and 02 byte for byte. |
| architecture/ (5 JSON files) |  | `Workforce-Source/definitions/agent-architecture` | 146-agent registry (11 orchestrators, 12 managers, 51 specialists, 72 workers), 2,932 capability bindings, 900 capabilities, hierarchy and coverage receipts. |
| contracts/AGENT-TIER-DEFINITION-CONTRACT.json |  | `Workforce-Source/definitions/agent-architecture` | Four responsibility classes and their authority limits; every agent starts reactive. |

## Port

| Package | Files in zip | Kept at | What it is for |
| --- | --- | --- | --- |
| AI_Modules_Core4_PASS1-PASS3-Lineage-Recovery | 471 | `Workforce-Source/port/assistant/echo-assist-core4-pass3` | Only copy of the TitanEchoAssist assistant, persona and tool registry code. PASS3 kept (newest pass here); PASS1-2 dropped. The canonical PASS4 is not in the upload. |
| Titan AI Assurance Engine Master v2.3.3 | 269 | `Workforce-Source/port/guardrails/assurance-engine-v2.3.3` | Output checks, rule packs and verification for drafts before approval. |
| Titan AI Core Master v0.5.0 | 121 | `Workforce-Source/port/assistant/titan-ai-core-v0.5.0` | Trusted principal, tenant actor and orchestration contracts for the shared runtime (#710). |
| Titan AI Master v1.5.4 | 354 | `Workforce-Source/port/assistant/titan-ai-v1.5.4` | Newest Titan AI runtime: personas, memory, approvals, receipts, skills, tool runtime. Main Assistant donor (#474). |
| Titan Autonomy Master v1.8.3 | 206 | `Workforce-Source/port/assistant/autonomy-v1.8.3` | Delegated authority envelope and execution guard for proactive team duties (#489). |
| Titan Interaction Engine Master v10.12.0 | 728 | `Workforce-Source/port/assistant/interaction-engine-v10.12.0` | Intent, slot, context and resolver engines; deterministic-first answers (#735-#737). MagicAI feature modules, compatibility donors and build output left out. |
| Titan Model Council Master v1.0.0-rc.2 | 154 | `Workforce-Source/port/assistant/model-council-v1.0.0-rc.2` | Model routing, cost guard and deliberation. Use for bounded model choice and budget only (#710). |
| Titan Signal Engine Master v0.20.0-rc.8.4 | 356 | `Workforce-Source/port/guardrails/signal-engine-v0.20.0-rc.8.4` | Signal and event schemas that trigger team duties. |
| Titan Trust Master v2.1.0 | 93 | `Workforce-Source/port/guardrails/trust-v2.1.0` | Trust and authorisation events, audit trail. |
| Titan Wisdom Engine Master v0.3.2 | 129 | `Workforce-Source/port/guardrails/wisdom-engine-v0.3.2` | Durable handoff and evidence patterns. |
| Titan-Command-Bus-v0.2.0-alpha.7-Pass5-Executable-Workforce-Contract-Cumulative | 105 | `Workforce-Source/port/teams/command-bus-v0.2.0-alpha.7` | Approval-bound command execution, idempotency and risk binding for team actions. |
| Titan-Financial-Engine-v0.4.0-Pass5-Executable-Workforce-Contract-Cumulative | 111 | `Workforce-Source/port/teams/financial-engine-v0.4.0` | Invoice and payment calculations for Finance Administration read and reconcile duties. |
| Titan-Ledger-v1.20.0-rc.5-Pass5-Executable-Workforce-Contract-Cumulative | 286 | `Workforce-Source/port/teams/ledger-v1.20.0-rc.5` | Ledger and reconciliation rules for the weekly reconciliation duty. No money movement. |
| Titan AI Workforce Master v0.97.0-alpha.83 | 658 | `Workforce-Source/port/teams/workforce-runtime-v0.97.0 + definitions/workforce-catalogue` | Newest workforce runtime: roles, members, delegation, handoff, outcomes, authority graph. Its team, division, role, responsibility and workflow JSON go to definitions/. |
| Titan Workforce Management Master Step 45 | 23 | `Workforce-Source/port/teams/worker-evidence-step45` | Worker evidence and provenance contracts for run receipts. |

## Later

| Package | Files in zip | Why |
| --- | --- | --- |
| Titan-AI-Vision-v1.12.6-Agent06-Pass6-Provider-Health-Execution-Cumulative | 146 | Vision provider. Post-MVP. |
| Titan-Forge-v0.9.0-alpha.8-Agent06-Pass6-Provider-Health-Execution-Cumulative | 239 | App and tool builder. Post-MVP. |
| Titan-MCP-v1.5.14-Agent06-Pass6-Provider-Health-Execution-Cumulative | 160 | MCP tool gateway. Post-MVP connector work. |
| Titan-Prime-v0.4.0-Pass5-Runtime-Availability-Handoff-Cumulative | 116 | Gateway and persistence prototype. Not needed for MVP. |
| TitanKnowledgeAuthority-Production-Orchestration-Operations-v1.6-Installer-1.7.8-Cumulative | 136 | Knowledge authority engine. Advanced retrieval is post-MVP (#615). |
| TitanNexus-Production-Orchestration-Operations-v1.6-Installer-1.7.8-Cumulative | 242 | Cross-engine orchestration. Not needed while one runtime coordinates three teams. |
| TitanRewind-Production-Orchestration-Operations-v1.6-Installer-1.7.8-Cumulative | 340 | Rollback and replay engine. Post-MVP. |
| AuditLog-Pass4-Source | 33 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| Auditing-Pass4-Source | 57 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| CleanQuality-Pass1-Source | 365 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| Complaint-Pass2-Source | 180 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| ComplianceIQ-Broken-Audit-Donors-Pass4 | 6 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| Inspection-Pass1-Source | 273 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| ReviewModule-Pass2-Source | 28 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| Titan-Connect-v0.10.6-Pass5-Executable-Workforce-Contract-Cumulative | 253 | Voice and messaging connector. Messaging is post-MVP. |
| Titan-Governance-v1.0.0-rc.2-Pass5-Durable-Execution-Cumulative | 250 | Governance, risk, security and secrets engines. The app already has native approvals and permissions; revisit post-MVP. |
| Titan-Locker-v1.1.0-alpha.6-Pass5-Durable-Execution-Cumulative | 72 | Governance, risk, security and secrets engines. The app already has native approvals and permissions; revisit post-MVP. |
| Titan-Payroll-CONSOLIDATED-UNION-MASTER-v0.1.0-rc.2-Workforce31 | 1027 | Payroll team. Post-MVP; agents never run pay. |
| Titan-People-CONSOLIDATED-UNION-MASTER-v1.0.0-rc.1-Workforce31 | 248 | People and HR team. Post-MVP. |
| Titan-Quality-Compliance-Team-CONSOLIDATED-UNION-MASTER-v0.8.0-Pass8 | 2436 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| Titan-Risk-Engine-v1.0.0-rc.3-Pass5-Durable-Execution-Cumulative | 284 | Governance, risk, security and secrets engines. The app already has native approvals and permissions; revisit post-MVP. |
| Titan-Shield-v1.0.0-rc.2-Pass5-Durable-Execution-Cumulative | 226 | Governance, risk, security and secrets engines. The app already has native approvals and permissions; revisit post-MVP. |
| TitanTrust-Nested-Pass3-Source | 88 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| feedback-Complaint-Pass2-Source | 134 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |
| feedback-Feedback-Pass2-Source | 151 | Quality and Compliance team (inspections, complaints, feedback, audits). Post-MVP; includes third-party vendor code that must not be copied. |

## Drop

| Package | Files in zip | Why |
| --- | --- | --- |
| AI-Agent-Gmail-Workforce-CONSOLIDATED-MASTER | 33 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| AI-Agent-Outlook-Workforce-CONSOLIDATED-MASTER | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| Agent-04-Runtime-Availability-Handoff-Pass5-CONSOLIDATED-MASTER | 3 | Bundle wrapper: only batch reports and checksums; its useful inner packages are listed separately. |
| Agent-05-Production-Orchestration-Operations-v1.6-CONSOLIDATED-MASTER | 2 | Bundle wrapper: only batch reports and checksums; its useful inner packages are listed separately. |
| Agent-06-Autonomy-Tools-Vision-Forge-Pass6-CONSOLIDATED-MASTER | 1 | Bundle wrapper: only batch reports and checksums; its useful inner packages are listed separately. |
| LEGACY-SUPERSEDED-Titan-AI-v1.5.2 | 381 | Older Titan AI (1.5.2, 1.5.3); 95-99 percent the same files as 1.5.4. |
| Titan-AI-Core-v0.5.0-Pass5-Runtime-Availability-Handoff-Cumulative | 146 | Second copy of AI Core 0.5.0 (68 percent identical); Master copy kept. |
| Titan-AI-v1.5.3-Pass5-Runtime-Availability-Handoff-Cumulative | 394 | Older Titan AI (1.5.2, 1.5.3); 95-99 percent the same files as 1.5.4. |
| Titan-Autonomy-v1.7.5-Agent06-Pass6-Provider-Health-Execution-Cumulative | 238 | Older Autonomy (1.7.5); 1.8.3 kept. |
| Titan-Model-Council-v1.0.0-rc.1-Pass5-Runtime-Availability-Handoff-Cumulative | 215 | Older Model Council (rc.1); rc.2 kept. |
| TitanSignalEngine-Production-Orchestration-Operations-v1.6-Installer-1.7.8-Cumulative | 414 | Older installer builds of Signal (rc.8.1) and Wisdom (0.3.0); newer Master copies kept. |
| TitanWisdomEngine-Production-Orchestration-Operations-v1.6-Installer-1.7.8-Cumulative | 143 | Older installer builds of Signal (rc.8.1) and Wisdom (0.3.0); newer Master copies kept. |
| Agent-02-Finance-Execution-Interaction-Pass5-CONSOLIDATED-MASTER | 4 | Bundle wrapper: only batch reports and checksums; its useful inner packages are listed separately. |
| Agent-03-Governance-Risk-Assurance-Pass5-CONSOLIDATED-MASTER | 2 | Bundle wrapper: only batch reports and checksums; its useful inner packages are listed separately. |
| Titan-AI-Assurance-Engine-v2.3.0-Pass5-Durable-Execution-Cumulative | 266 | Older Assurance Engine (2.3.0); 2.3.3 kept. |
| Titan-AI-Workforce-Step01-Canonical-Product-Definition-FROZEN | 7 | Contained in Step 03 byte for byte. |
| Titan-AI-Workforce-Step02-Authority-Hierarchy-FROZEN-CUMULATIVE | 11 | Contained in Step 03 byte for byte. |
| Titan-AI-Workforce-v0.75.0-alpha.48-Knowledge-Uncertainty-Feedback-Cumulative | 522 | Old workforce runtimes (0.75-0.80) from lineage recovery; 98-99 percent the same as each other and superseded by 0.97. |
| Titan-AI-Workforce-v0.76.0-alpha.49-Chain-Of-Command-Step01-Canonical-Contract-Cumulative | 529 | Contained in Step 03 byte for byte. |
| Titan-AI-Workforce-v0.77.0-alpha.50-Chain-Of-Command-Step02-Reviewer-Independence-Cumulative | 534 | Contained in Step 03 byte for byte. |
| Titan-AI-Workforce-v0.78.0-alpha.51-Chain-Of-Command-Step03-Reviewer-Resolution-Cumulative | 539 | Old workforce runtimes (0.75-0.80) from lineage recovery; 98-99 percent the same as each other and superseded by 0.97. |
| Titan-AI-Workforce-v0.79.0-alpha.52-Chain-Of-Command-Step04-Structured-Action-Packets-Cumulative | 544 | Old workforce runtimes (0.75-0.80) from lineage recovery; 98-99 percent the same as each other and superseded by 0.97. |
| Titan-AI-Workforce-v0.80.0-alpha.53-Chain-Of-Command-Step05-Processing-Hardening-Cumulative | 550 | Old workforce runtimes (0.75-0.80) from lineage recovery; 98-99 percent the same as each other and superseded by 0.97. |
| Titan-Interaction-Engine-v10.3.2-Pass5-Executable-Workforce-Contract-Cumulative | 675 | Older Interaction Engine (10.3.2); 10.12 kept. |
| Titan-Zero-31-Provider-Workforce-v0.77-v0.82-Lineage-Recovery | 7 | Lineage recovery bundle: older versions and content-addressed blobs, not usable code. |
| Titan-Zero-Workforce-PASS07A-to-PASS12A-LINEAGE-RECOVERY-v2 | 87 | Lineage recovery bundle: older versions and content-addressed blobs, not usable code. |
| Chatbot-v6.14.0-Coordinated-Pass1-7-Catchup-Cumulative-Delta | 38 | Chatbot (Mobile Apps 6.14) upgrade deltas; the app already has its own chatbot module. |
| Chatbot-v6.14.0-Coordinated-Pass7-Trigger-Authority-Migration-Delta | 8 | Chatbot (Mobile Apps 6.14) upgrade deltas; the app already has its own chatbot module. |
| README.md, MANIFEST.json |  | Bundle notes. The README lists private Drive folders, so it is not copied. |
| Titan-AI-Chat-Pro-v4.4-Coordinated-Pass7-Trigger-Authority-Migration-Awareness-Cumulative | 24 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| Titan-AI-Workforce-v0.27.0-alpha.27-Coordinated-Pass7-Trigger-Authority-Migration-Cumulative | 213 | Old workforce runtime (0.27); superseded by 0.97. |
| Titan-Agents-v1.8-Coordinated-Pass7-Trigger-Authority-Migration-Cumulative | 24 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| Titan-Workforce-AgentRuntime-ChatPro-Chatbot-Coordinated-Pass7-Handoff(2) | 2 | Handoff wrapper: README and verification only. |
| ai-agent | 215 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-gmail | 33 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-outlook | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-slack-channel | 7 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-tool-chatbot | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-tool-marketing-bot | 11 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-tool-social-media | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-agent-whatsapp-channel | 6 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro | 73 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-deep-research | 18 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-entity-highlight | 14 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-file-chat | 9 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-folders | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-gmail | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-google-calendar | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-google-drive | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-highlight-to-ask | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-memory | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-notion | 11 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-outlook | 12 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-skills | 22 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| ai-chat-pro-smart-image | 13 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| canvas | 10 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| chat-pro-temp-chat | 8 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| chat-setting | 24 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| chat-share | 8 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| contracts/PASS-05-RECEIPT.json |  | Historical pass receipt. |
| contracts/Pasted markdown(20260905-070358).md |  | Work prompt for a Chrome extension edition, not this app. |
| contracts/Titan Zero Operations merged plan.docx |  | Marked "Draft for internal review. Not for publication." Not copied into the public tree; its ideas (departments hand work on after checks, trust ladder) are summarised in the blueprint. |
| phone-call-agent | 83 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| project-records/ (6 projects) |  | Status and work plans for engineering projects (installation, investigation and others). Records, not code. |
| reference/ (4 files) |  | Historical roadmap, code discovery ledger and subgoal map (may hold private locators); convergence audit summarised in the blueprint. |
| voice-isolator | 4 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |
| webchat | 18 | Built on MagicAI marketplace extensions (AI Chat Pro, AI Agent and their add-ons). Third-party code, not ours to publish; email and chat connectors are post-MVP anyway. |

## Not checked

Licences were not audited. These engines were written as extensions for a third-party PHP host, so port the ideas and contracts into native TypeScript rather than copying host-specific code. Anything that names that host, its marketplace or its vendors stays out of the app.
