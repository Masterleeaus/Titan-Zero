/**
 * Email delivery for customer_messages.send (#489). Owner decision, 18 December 2026: an owner or manager approves
 * each team draft to a customer, then Titan Zero emails it. The tool registry already requires that approval for
 * every customer_send tool (runtime/always-approval.ts); this module only runs after it.
 *
 * What a send does, in order:
 *   0. Reconciles the tenant-scoped provider receipt for the canonical call key before any new effect.
 *   1. Reads the customer's email address from the company's own clients row. The address never comes from the tool
 *      input, so a draft cannot be pointed at another address.
 *   2. Runs the shared pre-send gate (suppression, consent, quiet hours), as booking reminders do.
 *   3. Uses an explicitly idempotent transport that atomically deduplicates concurrent/retried calls.
 * A plain SMTP/email sender cannot satisfy this contract. No real transport is mounted by this module.
 * The durable transport is tools/customer-email-outbox.ts (migration 0085); startup mounts it only when
 * WORKFORCE_CUSTOMER_EMAIL is exactly 'on'.
 *
 * Every refusal throws CustomerEmailError with a fixed code. Unknown delivery is marked transient for the
 * registry's existing uncertain-outcome path; the only permitted repeat is through the same durable call key.
 * No error carries the address. A sent result requires a provider receipt.
 */
import type { CompanyId } from '../../services/ai-runtime/types.ts';
import type { SqlExecutor } from '../runtime/pg-store.ts';
import type { PreSendGate } from '../../modules/comms/presend-gate.ts';
import { runAdapterPreSendGate } from '../../modules/comms/adapter-presend-gate.ts';

/** Subject used when the draft gives none. */
export const CUSTOMER_EMAIL_DEFAULT_SUBJECT = 'A message about your service';

export type CustomerEmailFailure =
  | 'database_unavailable'
  | 'client_not_found'
  | 'client_has_no_email'
  | 'send_blocked'
  | 'missing_idempotency_key'
  | 'dispatch_aborted'
  | 'send_rejected'
  | 'delivery_unknown';

export class CustomerEmailError extends Error {
  readonly code: CustomerEmailFailure;
  readonly transient: boolean;
  /** For send_blocked: the pre-send gate's reason code. */
  readonly detail: string | null;
  constructor(code: CustomerEmailFailure, detail: string | null = null) {
    super(detail === null ? `customer email: ${code}` : `customer email: ${code} (${detail})`);
    this.name = 'CustomerEmailError';
    this.code = code;
    this.transient = code === 'delivery_unknown';
    this.detail = detail;
  }
}

/** Only a durable provider/outbox adapter implementing this contract may be mounted.
 * The same tenant/key must identify one immutable delivery across processes and restarts.
 * readReceipt distinguishes a proven absent intent from a pending/ambiguous one.
 * sendOnce atomically claims the key, refuses changed payloads, and returns an existing
 * receipt (or unknown) rather than repeating an effect, including concurrent attempts.
 * Do not implement this port with an in-memory guard, a header alone or generic SMTP.
 */
export type CustomerEmailReceipt =
  | { status: 'absent' }
  | { status: 'sent'; messageId: string }
  | { status: 'rejected' }
  | { status: 'unknown' };

interface DeliveryIdentity {
  companyId: CompanyId;
  idempotencyKey: string;
}

export interface CustomerEmailTransport {
  readReceipt(identity: DeliveryIdentity): Promise<CustomerEmailReceipt>;
  sendOnce(message: DeliveryIdentity & {
    to: string;
    subject: string;
    text: string;
    headers: Record<string, string>;
    /** The person who approved this send (the verified approval's decider), or the human who ran the tool. */
    approvedBy: string;
    signal: AbortSignal;
  }): Promise<Exclude<CustomerEmailReceipt, { status: 'absent' }>>;
}

export interface CustomerEmailOptions {
  transport: CustomerEmailTransport;
  /** The shared pre-send gate. Required: an email to a customer never skips it. */
  gate: PreSendGate;
  /**
   * Reads the client's address in its own short tenant transaction when the call has no executor (no action journal).
   * Only the address lookup runs inside it; the provider is never called inside a tenant transaction.
   */
  readDb?: <T>(companyId: CompanyId, work: (db: SqlExecutor) => Promise<T>) => Promise<T>;
}

export interface CustomerEmailInput {
  clientId: string;
  body: string;
  subject?: string;
}

export interface CustomerEmailResult {
  status: 'sent';
  sent: true;
  channel: 'email';
  messageId: string;
}

export type CustomerEmailSend = (
  companyId: CompanyId,
  input: CustomerEmailInput,
  db: SqlExecutor | undefined,
  actorId: string,
  idempotencyKey: string | undefined,
  signal: AbortSignal,
) => Promise<CustomerEmailResult>;

const SIMPLE_ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

function confirmedReceipt(receipt: CustomerEmailReceipt): CustomerEmailResult | null {
  if (receipt?.status === 'absent') return null;
  if (receipt?.status === 'rejected') throw new CustomerEmailError('send_rejected');
  if (receipt?.status === 'sent' && typeof receipt.messageId === 'string' &&
      receipt.messageId.trim() !== '' && receipt.messageId.length <= 256) {
    return { status: 'sent', sent: true, channel: 'email', messageId: receipt.messageId };
  }
  throw new CustomerEmailError('delivery_unknown');
}

export function createCustomerEmailSend(options: CustomerEmailOptions): CustomerEmailSend {
  if (!options?.transport || typeof options.transport.readReceipt !== 'function' ||
      typeof options.transport.sendOnce !== 'function') {
    throw new TypeError('customer email needs a durable receipt and idempotent send transport');
  }
  if (!options.gate || typeof options.gate.check !== 'function' || typeof options.gate.recordBlock !== 'function') {
    throw new TypeError('customer email needs the shared pre-send gate');
  }
  return async (companyId, input, db, actorId, idempotencyKey, signal) => {
    if (typeof idempotencyKey !== 'string' || !/^[a-f0-9]{64}$/.test(idempotencyKey)) {
      throw new CustomerEmailError('missing_idempotency_key');
    }
    if (signal.aborted) throw new CustomerEmailError('dispatch_aborted');
    const identity = { companyId, idempotencyKey };
    let prior: CustomerEmailReceipt;
    try {
      prior = await options.transport.readReceipt(identity);
    } catch {
      throw new CustomerEmailError('delivery_unknown');
    }
    const confirmed = confirmedReceipt(prior);
    if (confirmed) return confirmed;
    const lookup = (executor: SqlExecutor) =>
      executor.query('SELECT email FROM clients WHERE company_id = $1 AND id = $2', [companyId, input.clientId]);
    let found: Awaited<ReturnType<SqlExecutor['query']>>;
    if (db) {
      found = await lookup(db);
    } else if (options.readDb) {
      try {
        found = await options.readDb(companyId, lookup);
      } catch {
        throw new CustomerEmailError('database_unavailable');
      }
    } else {
      throw new CustomerEmailError('database_unavailable');
    }
    if (found.rows.length !== 1) throw new CustomerEmailError('client_not_found');
    const raw = found.rows[0]?.email;
    const address = typeof raw === 'string' ? raw.trim() : '';
    if (address === '' || address.length > 254 || !SIMPLE_ADDRESS.test(address)) throw new CustomerEmailError('client_has_no_email');

    const gated = await runAdapterPreSendGate(
      { gate: options.gate, gateSurface: 'inbox' },
      { companyId, channel: 'email', address, actorId },
    );
    if (gated.ok === false) throw new CustomerEmailError('send_blocked', gated.reason);

    const subject = typeof input.subject === 'string' && input.subject.trim() !== '' ? input.subject.trim() : CUSTOMER_EMAIL_DEFAULT_SUBJECT;
    if (signal.aborted) throw new CustomerEmailError('dispatch_aborted');
    let receipt: CustomerEmailReceipt;
    try {
      receipt = await options.transport.sendOnce({
        ...identity, to: address, subject, text: input.body,
        headers: { 'X-Titan-Source': 'agent-team' }, approvedBy: actorId, signal,
      });
    } catch {
      throw new CustomerEmailError('delivery_unknown');
    }
    const delivered = confirmedReceipt(receipt);
    if (!delivered) throw new CustomerEmailError('delivery_unknown');
    return delivered;
  };
}
