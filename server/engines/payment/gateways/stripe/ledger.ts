/**
 * Stripe credit purchases and chargebacks, each recorded in one database transaction (#1409).
 *
 * Stripe redelivers an event after a slow or failed reply, and the server can stop between two writes. So every
 * change one event makes to the money ledger (the payment row, the credit ledger, the user's balance, the refund
 * row, the transaction status and the suspension) commits together or not at all. A transaction-scoped advisory lock
 * on the event serialises two copies of the same event, and the duplicate check runs inside the same transaction.
 *
 * Emails, audit lines and invoice PDFs are not part of the ledger. The caller sends them after a commit that recorded
 * something new; a redelivery of an already-recorded event sends nothing.
 *
 * onStep is a test seam: it is called after each write, and a throw there must roll back everything before it.
 */

export interface LedgerClient {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
  release(): void;
}

export interface LedgerPool {
  connect(): Promise<LedgerClient>;
}

export type LedgerStep = (step: string) => void | Promise<void>;

async function inTransaction<T>(pool: LedgerPool, lockKey: string, work: (client: LedgerClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    client.release();
  }
}

export interface CreditPurchaseInput {
  userId: string;
  /** Stripe payment intent id, or the checkout session id when there is none. */
  gatewayId: string;
  packageId: string;
  credits: number;
  /** Decimal amount as text, for example "19.00". */
  amount: string;
  currency: string;
  /** Description on the payment row, for example "Starter Credit Purchase". */
  paymentDescription: string;
  /** Description on the credit ledger row, for example "Purchased Starter". */
  creditDescription: string;
}

export type CreditPurchaseResult =
  | { created: true; transactionId: string; creditsAdded: boolean }
  | { created: false; transactionId: string };

/**
 * Records a credit purchase once: payment row, credit ledger row and balance, together.
 *
 * A credit ledger row that an older, non-atomic code path left without its payment row means the credits were
 * already given; the payment row is then added on its own (creditsAdded false) so the balance is never raised twice.
 */
export function recordStripeCreditPurchase(
  pool: LedgerPool,
  input: CreditPurchaseInput,
  onStep?: LedgerStep,
): Promise<CreditPurchaseResult> {
  if (!Number.isSafeInteger(input.credits) || input.credits <= 0) throw new Error('credits must be a positive integer');
  return inTransaction(pool, `stripe-credit-purchase:${input.gatewayId}`, async (client) => {
    const existing = await client.query(
      `SELECT id FROM payment_transactions WHERE gateway = 'stripe' AND gateway_transaction_id = $1 ORDER BY created_at LIMIT 1`,
      [input.gatewayId],
    );
    if (existing.rows.length > 0) return { created: false, transactionId: String(existing.rows[0].id) };

    const inserted = await client.query(
      `INSERT INTO payment_transactions
         (user_id, type, gateway, gateway_transaction_id, amount, currency, credit_package_id, credits_awarded,
          description, status, completed_at)
       VALUES ($1, 'credits', 'stripe', $2, $3, $4, $5, $6, $7, 'completed', now())
       RETURNING id`,
      [input.userId, input.gatewayId, input.amount, input.currency, input.packageId, input.credits, input.paymentDescription],
    );
    const transactionId = String(inserted.rows[0].id);
    await onStep?.('payment_transaction');

    const given = await client.query('SELECT 1 FROM credit_transactions WHERE stripe_payment_id = $1 LIMIT 1', [input.gatewayId]);
    if (given.rows.length > 0) return { created: true, transactionId, creditsAdded: false };

    await client.query(
      `INSERT INTO credit_transactions (user_id, type, amount, description, stripe_payment_id)
       VALUES ($1, 'credit', $2, $3, $4)`,
      [input.userId, input.credits, input.creditDescription, input.gatewayId],
    );
    await onStep?.('credit_transaction');

    const balance = await client.query('UPDATE users SET credits = COALESCE(credits, 0) + $2 WHERE id = $1', [input.userId, input.credits]);
    if (balance.rowCount !== 1) throw new Error('credit purchase user not found');
    await onStep?.('balance');

    return { created: true, transactionId, creditsAdded: true };
  });
}

export interface ChargebackInput {
  chargeId: string;
  disputeId: string;
  reason: string | null;
  status: string | null;
  /** Dispute amount in the smallest currency unit. */
  disputeAmount: number;
}

export type ChargebackResult =
  | { outcome: 'recorded'; userId: string; transactionId: string; creditsReversed: number; currency: string }
  | { outcome: 'already_recorded'; userId: string; transactionId: string }
  | { outcome: 'no_transaction' };

/**
 * Records a chargeback once: credits taken back (never below zero), the chargeback refund row, the transaction
 * marked refunded and the user suspended, together.
 */
export function recordStripeChargeback(pool: LedgerPool, input: ChargebackInput, onStep?: LedgerStep): Promise<ChargebackResult> {
  return inTransaction(pool, `stripe-dispute:${input.disputeId}`, async (client) => {
    const found = await client.query(
      `SELECT id, user_id, type, credits_awarded, amount, currency FROM payment_transactions
        WHERE gateway = 'stripe' AND gateway_transaction_id = $1 ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [input.chargeId],
    );
    if (found.rows.length === 0) return { outcome: 'no_transaction' };
    const tx = found.rows[0];
    const transactionId = String(tx.id);
    const userId = String(tx.user_id);

    const recorded = await client.query(
      'SELECT 1 FROM refunds WHERE transaction_id = $1 AND gateway_refund_id = $2 LIMIT 1',
      [transactionId, input.disputeId],
    );
    if (recorded.rows.length > 0) return { outcome: 'already_recorded', userId, transactionId };

    const awarded = Number(tx.credits_awarded ?? 0);
    const creditsReversed = tx.type === 'credits' && Number.isSafeInteger(awarded) && awarded > 0 ? awarded : 0;
    if (creditsReversed > 0) {
      await client.query('UPDATE users SET credits = GREATEST(0, COALESCE(credits, 0) - $2) WHERE id = $1', [userId, creditsReversed]);
      await onStep?.('credits_reversed');
    }

    await client.query(
      `INSERT INTO refunds
         (transaction_id, user_id, amount, currency, gateway, gateway_refund_id, reason, initiated_by, status,
          credits_reversed, user_suspended, metadata, processed_at)
       VALUES ($1, $2, $3, $4, 'stripe', $5, 'chargeback', 'gateway', 'completed', $6, true, $7::jsonb, now())`,
      [
        transactionId, userId, tx.amount, tx.currency, input.disputeId,
        creditsReversed > 0 ? creditsReversed : null,
        JSON.stringify({
          userSuspended: true,
          disputeReason: input.reason || 'unknown',
          disputeStatus: input.status,
          disputeAmount: input.disputeAmount,
        }),
      ],
    );
    await onStep?.('refund');

    await client.query(`UPDATE payment_transactions SET status = 'refunded', updated_at = now() WHERE id = $1`, [transactionId]);
    await onStep?.('transaction_refunded');

    await client.query('UPDATE users SET is_active = false WHERE id = $1', [userId]);
    await onStep?.('user_suspended');

    return { outcome: 'recorded', userId, transactionId, creditsReversed, currency: String(tx.currency) };
  });
}
