# Invoice receipt reconciliation and complete-history limit

Scope: native Titan Zero invoices, #684 and #1115. This runbook describes existing safety behaviour, not authority to alter a ledger or collect money.

## Current contract

- Fresh entries require the locked invoice's complete recorded history to reconcile to its balance, currency, tenant, invoice and required evidence. The reader supports at most 500 receipts per invoice.
- A verified history of 499 entries can accept the 500th if the balance permits. At 500, fresh entries return HTTP 409 / PAYMENT_HISTORY_LIMIT. Above 500 or with inconsistent or incomplete evidence, history is unverified and no partial history is presented as complete. PAYMENT_LEDGER_UNVERIFIED is not proof that a bank transfer failed.
- Exact saved idempotency replay precedes the fresh-entry guard. Never alter its key, amount, identity, method, date, reference or evidence to bypass a conflict. A successful replay is not another receipt or transfer.

## Owner-directed triage

1. Stop fresh entries. Preserve the original browser journal, invoice and receipt references, time, error code and audit evidence. Do not clear local storage or create another key for an uncertain attempt.
2. Refresh the invoice and history under the same authorized company and actor. If an exact pending receipt exists, use its existing retry path; verify the response and resulting balance. An unverified result is not proof of a reconciled balance.
3. The owner compares recorded evidence with independent cash or bank records. Escalate the verified 500-entry limit or any unverified history to authorized support using the invoice reference and minimum necessary evidence through an approved private channel. Do not publish customer bank details in GitHub issues.
4. Support investigates an authorized isolated copy first, preserving original evidence. This runbook authorizes no ad hoc SQL update, deletion, fabricated receipt, cap change, trigger bypass or offsetting payment.
5. A correction requiring a ledger write or a larger verified history needs an owner-approved, separately reviewed and tested correction procedure (#877), including tenant isolation, idempotency, complete reconciliation and audit preservation. No mounted correction endpoint or unlimited history is claimed here. Keep fresh entry blocked until the authorized resolution is verified.

## Acceptance

On disposable PostgreSQL, verify 499/500/501, balanced legacy rows with missing evidence, exact replay, unchanged balance/count/audit on refusal, tenant isolation and owner-visible explanation. Recorded receipts do not process or independently verify bank settlement. Real staging and upgrade/restore acceptance remain separate.

Evidence: #1253, tests/business/service-invoice-receipt-reconciliation.test.mjs, tests/postgres/tenant-postgres-invoice-receipts.test.mjs. The 500-entry bound supersedes earlier language implying no display-history cap.
