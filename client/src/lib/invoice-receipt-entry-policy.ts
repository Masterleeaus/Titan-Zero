/** A known ledger mismatch blocks fresh receipt entry, not reconciliation of an existing exact journaled attempt.
 * The tenant-scoped invoice API retains authority over receipt acceptance.
 */
export function blocksNewInvoiceReceipt(hasPendingReceipt: boolean, evidence: unknown): boolean {
  return !hasPendingReceipt && evidence === "unverified";
}
