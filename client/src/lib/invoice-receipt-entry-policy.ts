/** The UI reflects the server's complete-history bound, not a payment amount cap.
 * The API remains authoritative; exact saved retries remain available.
 */
export const INVOICE_RECEIPT_VERIFICATION_LIMIT = 500;
export function blocksNewInvoiceReceipt(hasPendingReceipt: boolean, evidence: unknown, receiptCount?: number): boolean {
  return !hasPendingReceipt && (evidence === "unverified" ||
    (evidence === "recorded" && typeof receiptCount === "number" && receiptCount >= INVOICE_RECEIPT_VERIFICATION_LIMIT));
}
