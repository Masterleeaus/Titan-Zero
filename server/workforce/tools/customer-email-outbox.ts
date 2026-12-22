/**
 * Durable send record for approved Agent Team customer emails (#489, #1218; migration 0085).
 *
 * This is the CustomerEmailTransport that customer-email.ts asks for. It keeps one row per company and canonical call
 * key in its own tenant transaction, committed before the provider is called and outside the action journal
 * transaction, so a journal rollback cannot erase it.
 *
 * sendOnce, in order:
 *   1. Refuses (status 'rejected', nothing sent) when no named human approved the send.
 *   2. Inserts the row as 'claimed' with the message digest and the approver. Only the call that inserts it may send.
 *   3. A call that finds the row already there sends nothing. A different digest is refused as 'rejected'. Otherwise it
 *      returns the recorded receipt, or 'unknown' while the first attempt is unsettled.
 *   4. Calls the provider once and settles the row: 'sent' with the provider's message id, 'rejected', or 'unknown'.
 *      A row left 'claimed' (a crash or a lost reply) stays 'unknown' and is never sent again: the owner decides.
 *
 * Delivery is at most once per key. The row keeps a digest of the message, never the address or the body.
 */
import { createHash } from 'node:crypto';
import type { CompanyId } from '../../services/ai-runtime/types.ts';
import { withTenant, type TenantPool } from '../../infrastructure/database/tenant-context.ts';
import type { CustomerEmailReceipt, CustomerEmailTransport } from './customer-email.ts';
import type { EmailSender } from '../../modules/comms/email-send-transport.ts';

/** Actor id used when no human identity reached the send. It never counts as an approver. */
export const UNNAMED_TEAM_ACTOR = 'agent-team';

export type CustomerEmailProviderResult =
  | { status: 'sent'; messageId: string }
  | { status: 'rejected' }
  | { status: 'unknown' };

/** One real delivery attempt. Called at most once per key, only after the send record is committed. */
export type CustomerEmailProvider = (message: {
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<CustomerEmailProviderResult>;

/** Runs work in one committed tenant transaction for one company. */
export type OutboxTenantRunner = <T>(
  companyId: CompanyId,
  work: (db: { query(text: string, values: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>,
) => Promise<T>;

export interface CustomerEmailOutboxOptions {
  provider: CustomerEmailProvider;
  /** Production: withTenant on desk_app over the app pool (createPostgresCustomerEmailOutbox). */
  run: OutboxTenantRunner;
}

const SHA = /^[0-9a-f]{64}$/;

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>).sort()
    .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(',')}}`;
}

/** Digest of what would be sent. Two calls with the same key must carry the same digest. */
export function customerEmailPayloadSha256(message: { to: string; subject: string; text: string; headers: Record<string, string> }): string {
  return createHash('sha256').update(stable({ to: message.to, subject: message.subject, text: message.text, headers: message.headers })).digest('hex');
}

/** True when the actor names a person. The unnamed team actor and blank ids never count. */
export function isNamedApprover(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 200 && value.trim() !== UNNAMED_TEAM_ACTOR;
}

function receiptFrom(row: Record<string, unknown> | undefined): CustomerEmailReceipt {
  if (row === undefined) return { status: 'absent' };
  if (row.status === 'sent' && typeof row.provider_message_id === 'string' && row.provider_message_id !== '') {
    return { status: 'sent', messageId: row.provider_message_id };
  }
  if (row.status === 'rejected') return { status: 'rejected' };
  return { status: 'unknown' };
}

export function createCustomerEmailOutbox(options: CustomerEmailOutboxOptions): CustomerEmailTransport {
  if (!options || typeof options.provider !== 'function' || typeof options.run !== 'function') {
    throw new TypeError('customer email outbox needs a provider and a tenant runner');
  }
  const { provider, run } = options;

  async function settle(companyId: CompanyId, key: string, result: CustomerEmailProviderResult): Promise<void> {
    const sent = result.status === 'sent';
    await run(companyId, (db) => db.query(
      `UPDATE public.workforce_customer_email_outbox
          SET status = $3, provider_message_id = $4, settled_at = now()
        WHERE company_id = $1::uuid AND idempotency_key = $2 AND status = 'claimed'`,
      [companyId, key, result.status, sent ? result.messageId : null]));
  }

  return {
    async readReceipt({ companyId, idempotencyKey }) {
      if (typeof idempotencyKey !== 'string' || !SHA.test(idempotencyKey)) return { status: 'unknown' };
      const rows = await run(companyId, async (db) => (await db.query(
        `SELECT status, provider_message_id FROM public.workforce_customer_email_outbox
          WHERE company_id = $1::uuid AND idempotency_key = $2`,
        [companyId, idempotencyKey])).rows);
      return receiptFrom(rows[0]);
    },

    async sendOnce(message) {
      const { companyId, idempotencyKey, approvedBy, signal } = message;
      if (typeof idempotencyKey !== 'string' || !SHA.test(idempotencyKey)) return { status: 'unknown' };
      // Owner decision, 18 December 2026: an owner or manager approves, then Titan Zero emails. No named person, no send.
      if (!isNamedApprover(approvedBy)) return { status: 'rejected' };
      const headers = { ...message.headers, 'Idempotency-Key': idempotencyKey };
      const digest = customerEmailPayloadSha256({ to: message.to, subject: message.subject, text: message.text, headers });

      const claimed = await run(companyId, async (db) => (await db.query(
        `INSERT INTO public.workforce_customer_email_outbox (company_id, idempotency_key, payload_sha256, approved_by)
         VALUES ($1::uuid, $2, $3, $4)
         ON CONFLICT (company_id, idempotency_key) DO NOTHING
         RETURNING 1 AS claimed`,
        [companyId, idempotencyKey, digest, approvedBy.trim()])).rows.length === 1);

      if (!claimed) {
        const rows = await run(companyId, async (db) => (await db.query(
          `SELECT status, provider_message_id, payload_sha256 FROM public.workforce_customer_email_outbox
            WHERE company_id = $1::uuid AND idempotency_key = $2`,
          [companyId, idempotencyKey])).rows);
        const row = rows[0];
        if (row === undefined) return { status: 'unknown' };
        if (row.payload_sha256 !== digest) return { status: 'rejected' };
        const prior = receiptFrom(row);
        return prior.status === 'absent' ? { status: 'unknown' } : prior;
      }

      if (signal.aborted) {
        // Nothing was sent. Settle as unknown rather than free the key: a key with a row is never sent again.
        await settle(companyId, idempotencyKey, { status: 'unknown' }).catch(() => undefined);
        return { status: 'unknown' };
      }

      let result: CustomerEmailProviderResult;
      try {
        result = await provider({ to: message.to, subject: message.subject, text: message.text, headers, signal });
      } catch {
        result = { status: 'unknown' };
      }
      if (result?.status === 'sent' && (typeof result.messageId !== 'string' || result.messageId.trim() === '' || result.messageId.length > 256)) {
        result = { status: 'unknown' };
      }
      if (result?.status !== 'sent' && result?.status !== 'rejected') result = { status: 'unknown' };
      try {
        await settle(companyId, idempotencyKey, result);
      } catch {
        // The provider has answered but the record could not be settled. The row stays 'claimed', which reads as
        // unknown, so nothing is ever sent again for this key. Report what the provider said.
      }
      return result;
    },
  };
}

/** The production outbox over the app pool, on the restricted desk_app role. */
export function createPostgresCustomerEmailOutbox(pool: TenantPool, provider: CustomerEmailProvider): CustomerEmailTransport {
  return createCustomerEmailOutbox({
    provider,
    run: (companyId, work) => withTenant(pool, companyId, (client) => work({
      async query(text, values) {
        const result = await client.query<Record<string, unknown>>(text, [...values]);
        return { rows: result.rows };
      },
    }), { appRole: 'desk_app' }),
  });
}

/**
 * Adapts a plain sender (EmailService over SMTP) as a provider. Its failure cannot tell a refusal from a lost reply,
 * so every failure is 'unknown', never 'rejected', and the outbox never retries it.
 */
export function providerFromEmailSender(sender: EmailSender): CustomerEmailProvider {
  return async (message) => {
    const result = await sender({ to: message.to, subject: message.subject, text: message.text, headers: message.headers });
    if (result?.success === true && typeof result.messageId === 'string' && result.messageId.trim() !== '') {
      return { status: 'sent', messageId: result.messageId.trim() };
    }
    return { status: 'unknown' };
  };
}
