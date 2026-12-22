# Native donor evidence-to-cash source consolidation

Pinned donor: Masterleeaus/Titan-Zero-Field-Service-Workforce@e74cfa4523de1fc33fa7c7b867cc90accecc2923.

54 original files, 227,628 bytes, copied without modification: complete 17-file Jobs Agent and 25-file Invoicing Agent source folders, and 12 upstream invoicing suites (115 explicit test declarations). Source manifest gives every exact blob and issue owner. The original suites import `../titan-workforce/`; source is laid out accordingly to preserve original imports. The native test wrapper runs all original invoicing tests and checks every source hash.

## Scope and safe integration sequence

- #722 / #706: adapt completion readiness, evidence, handoffs, and exceptions only from authoritative native work orders, visits, criteria and approval receipts. Do not use permissive donor evidence counts to authorize completion.
- #1115 / #927: reuse invoice readiness, exact minor-unit calculations, lifecycle, review, correction, payment monitoring and reconciliation as strictly validated candidate logic. Source references, tax basis, totals and company identity must be verified against canonical approved records, not synthesized. Do not let donor settings or a self-described certification authorize issue/send/refund/settlement.
- #794: jobs-offline-sync imports the original `titan-offline/conflict-retry-policy.mjs`, which is outside this transfer. Reconcile the existing native offline source transfer (#1193), rather than duplicating it. The aggregate Jobs Agent runtime is not import-ready until that dependency is mapped. Standalone readiness/evidence modules remain source candidates.
- #481: native existing business modules and PostgreSQL/Express routes remain the only record and execution authority. No second runtime, automatic send, external provider, payment writer or changed approval rule. This is source consolidation, not completed product integration. No live caller; no release or owner approval inferred.

Original source rights and independent CI/scan/acceptance still required. Related active #1173 (job completion), #1145 (receipt evidence), #1181 (approved scope) remain untouched.
