/**
 * Finance Administration reads on the canonical Supercharged records (issue 489).
 *
 * invoices.list, invoices.get and payments.list read public.service_invoices and public.service_invoice_payments,
 * the tables the core quote -> job -> invoice -> payment workflow writes. Every read runs inside withTenant: one
 * transaction on the restricted desk_app role with app.company_id set, so row-level security pins the company.
 * Each query also names the company and checks the pinned setting, and every returned row is checked again.
 *
 * Read-only. Booking reads are passed through to the given store (canonical-booking-read-store.ts in production).
 * Type-only imports apart from withTenant, so the module loads without installed packages.
 */
import { withTenant, type TenantPool, type TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import type { CompanyId } from '../../services/ai-runtime/types.ts';
import type { InvoiceQuery, InvoiceRow, PaymentQuery, PaymentRow, ReadStore } from './read-handlers.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Canonical invoice states (migration 0048). */
export const CANONICAL_INVOICE_STATUSES = ['draft', 'sent', 'partial', 'overdue', 'paid', 'void'] as const;
/** States that still have an unpaid balance. Same rule as the overdue Smart Task (service-invoice-overdue.mjs). */
const UNPAID_ISSUED = "('sent','partial','overdue')";
const MAX_LIMIT = 51;

export class CanonicalReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalReadError';
  }
}

interface InvoiceDbRow {
  tenant: string;
  company_id: string;
  id: string;
  client_id: string;
  customer_name: string;
  total_cents: number;
  paid_cents: number;
  currency: string;
  status: string;
  issued_at: Date | string | null;
  due_at: Date | string | null;
  paid_at: Date | string | null;
  created_at: Date | string;
}

interface PaymentDbRow {
  tenant: string;
  company_id: string;
  id: string;
  invoice_id: string;
  amount_cents: number;
  currency: string;
  method: string;
  recorded_at: Date | string;
}

const iso = (value: Date | string | null): string | null => {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new CanonicalReadError('Invalid timestamp in canonical record');
  return date.toISOString();
};

/** Whole cents to a fixed two-decimal amount, without floating point. */
export function centsToAmount(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new CanonicalReadError('Invalid amount in canonical record');
  const whole = Math.floor(cents / 100);
  const rest = cents % 100;
  return `${whole}.${rest < 10 ? '0' : ''}${rest}`;
}

const limitOf = (limit: number): number => {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new CanonicalReadError('Invalid read limit');
  return limit;
};

const checkScope = (companyId: string, row: { tenant: string; company_id: string }): void => {
  if (row.tenant !== companyId || row.company_id !== companyId) throw new CanonicalReadError('Canonical read scope mismatch');
};

function invoiceRow(companyId: string, row: InvoiceDbRow): InvoiceRow {
  checkScope(companyId, row);
  if (!(CANONICAL_INVOICE_STATUSES as readonly string[]).includes(row.status)) throw new CanonicalReadError('Unknown invoice status');
  return {
    companyId: companyId as CompanyId,
    id: row.id,
    // Canonical service invoices have no separate number; the id is the reference staff see in the workspace.
    invoiceNumber: row.id,
    clientId: row.client_id,
    customerName: row.customer_name,
    total: centsToAmount(row.total_cents),
    outstanding: centsToAmount(row.total_cents - row.paid_cents),
    currency: row.currency,
    status: row.status,
    issuedAt: iso(row.issued_at) ?? (iso(row.created_at) as string),
    dueAt: iso(row.due_at),
    paidAt: iso(row.paid_at),
  };
}

function paymentRow(companyId: string, row: PaymentDbRow): PaymentRow {
  checkScope(companyId, row);
  const recorded = iso(row.recorded_at) as string;
  return {
    companyId: companyId as CompanyId,
    id: row.id,
    invoiceId: row.invoice_id,
    type: row.method,
    amount: centsToAmount(row.amount_cents),
    currency: row.currency,
    // Only effective receipts are listed here. Reversed receipts and reversal evidence remain in canonical invoice history; reversal is not a refund.
    status: 'completed',
    description: 'Recorded payment',
    createdAt: recorded,
    completedAt: recorded,
  };
}

const INVOICE_COLUMNS = `current_setting('app.company_id',true) AS tenant, i.company_id::text AS company_id, i.id::text AS id,
  i.client_id::text AS client_id, c.name AS customer_name, i.total_cents, i.paid_cents, i.currency, i.status, i.issued_at, i.due_at, i.paid_at, i.created_at`;
const INVOICE_FROM = `FROM public.service_invoices i
  JOIN public.clients c ON c.company_id=i.company_id AND c.id=i.client_id
 WHERE i.company_id=$1::uuid AND i.company_id=nullif(current_setting('app.company_id',true),'')::uuid`;

export async function listCanonicalInvoices(db: Pick<TenantQueryClient, 'query'>, companyId: string, query: InvoiceQuery): Promise<InvoiceRow[]> {
  const limit = limitOf(query.limit);
  const status = query.status;
  const values: unknown[] = [companyId];
  let filter = '';
  if (status === 'overdue') {
    // Overdue means issued, unpaid and past its due date, whatever the stored label says.
    filter = ` AND i.status IN ${UNPAID_ISSUED} AND i.paid_cents<i.total_cents AND i.due_at IS NOT NULL AND i.due_at<now()`;
  } else if (status !== undefined) {
    if (!(CANONICAL_INVOICE_STATUSES as readonly string[]).includes(status)) throw new CanonicalReadError('Invalid invoice status');
    values.push(status);
    filter = ` AND i.status=$${values.length}`;
  }
  values.push(limit);
  // Select the oldest due invoices before limiting the page used by Finance reminders.
  const order = status === 'overdue' ? 'i.due_at ASC, i.id' : 'coalesce(i.issued_at,i.created_at) DESC, i.id';
  const result = await db.query<InvoiceDbRow>(
    `SELECT ${INVOICE_COLUMNS} ${INVOICE_FROM}${filter} ORDER BY ${order} LIMIT $${values.length}`,
    values,
  );
  return result.rows.map((row) => invoiceRow(companyId, row));
}

export async function getCanonicalInvoice(db: Pick<TenantQueryClient, 'query'>, companyId: string, id: string): Promise<InvoiceRow | null> {
  if (!UUID.test(id)) return null;
  const result = await db.query<InvoiceDbRow>(`SELECT ${INVOICE_COLUMNS} ${INVOICE_FROM} AND i.id=$2::uuid`, [companyId, id]);
  if (result.rows.length > 1) throw new CanonicalReadError('Canonical read returned more than one invoice');
  return result.rows.length === 1 ? invoiceRow(companyId, result.rows[0]) : null;
}

export async function listCanonicalPayments(db: Pick<TenantQueryClient, 'query'>, companyId: string, query: PaymentQuery): Promise<PaymentRow[]> {
  const limit = limitOf(query.limit);
  if (query.status !== undefined && query.status !== 'completed') return [];
  const result = await db.query<PaymentDbRow>(
    `SELECT current_setting('app.company_id',true) AS tenant, p.company_id::text AS company_id, p.id::text AS id,
            p.invoice_id::text AS invoice_id, p.amount_cents, p.currency, p.method, p.recorded_at
       FROM public.service_invoice_payments p
      WHERE p.company_id=$1::uuid AND p.company_id=nullif(current_setting('app.company_id',true),'')::uuid
        AND NOT EXISTS (SELECT 1 FROM public.service_invoice_payment_reversals r
                         WHERE r.company_id=p.company_id AND r.invoice_id=p.invoice_id AND r.payment_id=p.id)
      ORDER BY p.recorded_at DESC, p.id
      LIMIT $2`,
    [companyId, limit],
  );
  return result.rows.map((row) => paymentRow(companyId, row));
}

export interface CanonicalFinanceReadStoreOptions {
  pool: TenantPool;
  /** Booking reads, which this store does not own. */
  bookings: Pick<ReadStore, 'listBookings' | 'getBooking'>;
  /** Restricted role for the tenant transaction. Defaults to withTenant's own default. */
  appRole?: string;
}

/** A ReadStore whose invoice and payment reads use the canonical records, tenant-pinned per call. */
export function createCanonicalFinanceReadStore(options: CanonicalFinanceReadStoreOptions): ReadStore {
  const { pool, bookings } = options;
  if (!pool || typeof pool.connect !== 'function') throw new Error('canonical finance reads need a pool');
  if (!bookings || typeof bookings.listBookings !== 'function' || typeof bookings.getBooking !== 'function') {
    throw new Error('canonical finance reads need a booking store');
  }
  const tenantOptions = options.appRole === undefined ? {} : { appRole: options.appRole };
  const scoped = <T>(companyId: string, fn: (db: TenantQueryClient) => Promise<T>): Promise<T> =>
    withTenant(pool, companyId, fn, tenantOptions);
  return {
    listBookings: (companyId, query) => bookings.listBookings(companyId, query),
    getBooking: (companyId, id) => bookings.getBooking(companyId, id),
    listInvoices: (companyId, query) => scoped(companyId, (db) => listCanonicalInvoices(db, companyId, query)),
    getInvoice: (companyId, id) => scoped(companyId, (db) => getCanonicalInvoice(db, companyId, id)),
    listPayments: (companyId, query) => scoped(companyId, (db) => listCanonicalPayments(db, companyId, query)),
  };
}
