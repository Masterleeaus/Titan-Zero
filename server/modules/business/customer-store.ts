/** Business customers and their properties (#1407). Same tables, columns and audit receipts as the
 * desk customer routes (/api/desk/clients). Every call needs a pinned withTenant transaction and an
 * upstream membership check. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { recordCustomerMutation } from '../../routes/core/customer-audit.ts';

export const customerFields = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).or(z.literal('')).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
export const customerPatch = customerFields.partial().strict().refine(v => Object.keys(v).length > 0, 'At least one field is required');
export const propertyFields = z.object({
  name: z.string().trim().max(200).nullable().optional(),
  address: z.string().trim().min(1).max(500),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  zip: z.string().trim().max(30).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
export const propertyPatch = propertyFields.partial().strict().refine(v => Object.keys(v).length > 0, 'At least one field is required');
const timestamp = z.union([z.string(), z.date()]);
export const propertyRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), clientId: z.string().uuid(), name: z.string().nullable(), address: z.string(), city: z.string().nullable(), state: z.string().nullable(), zip: z.string().nullable(), notes: z.string().nullable(), createdAt: timestamp, updatedAt: timestamp });
export const customerRecord = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), name: z.string(), email: z.string().nullable(), phone: z.string().nullable(), notes: z.string().nullable(), createdAt: timestamp, updatedAt: timestamp });
export const CUSTOMER_DETAIL_PROPERTY_LIMIT = 100;
export const customerWithProperties = customerRecord.extend({ properties: z.array(propertyRecord).max(CUSTOMER_DETAIL_PROPERTY_LIMIT), propertiesNextCursor: z.string().nullable() });

type Client = Pick<TenantQueryClient, 'query'>;
type Row = Record<string, unknown> & { id: string };
type CustomerInput = z.infer<typeof customerFields>;
type PropertyInput = z.infer<typeof propertyFields>;
const CUSTOMER = `id, company_id AS "companyId", name, email, phone, notes, created_at AS "createdAt", updated_at AS "updatedAt"`;
const PROPERTY = `id, company_id AS "companyId", client_id AS "clientId", name, address, city, state, zip, notes, created_at AS "createdAt", updated_at AS "updatedAt"`;
const blank = (v: unknown) => (v === '' || v === undefined ? null : v);
const fingerprint = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

/** A receipt and its resource commit together. The receipt outlives resource deletion, and contains no raw request fields. */
async function reserveCreation(db: Client, companyId: string, kind: 'client' | 'property', id: string, hash: string) {
  const created = await db.query('INSERT INTO public.api_v1_customer_creation_receipts (company_id, resource_type, idempotency_key, request_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING idempotency_key', [companyId, kind, id, hash]);
  if (created.rows.length) return 'new';
  const saved = (await db.query<{ request_hash: string }>('SELECT request_hash FROM public.api_v1_customer_creation_receipts WHERE company_id = $1 AND resource_type = $2 AND idempotency_key = $3', [companyId, kind, id])).rows[0];
  return saved?.request_hash === hash ? 'replay' : 'conflict';
}
function assignments(patch: Record<string, unknown>, columns: readonly string[], values: unknown[]): string {
  const set: string[] = [];
  for (const key of columns) if (patch[key] !== undefined) { values.push(blank(patch[key])); set.push(`${key} = $${values.length}`); }
  set.push('updated_at = now()');
  return set.join(', ');
}
/** Most recently changed first, like the desk directory. */
export async function listCustomers(db: Client, companyId: string, { search = '', limit, offset }: { search?: string; limit: number; offset: number }) {
  const values: unknown[] = [companyId, limit, offset];
  let filter = '';
  if (search) { values.push(`%${search.replace(/[\\%_]/g, c => '\\' + c)}%`); filter = ` AND (name ILIKE $4 OR COALESCE(email,'') ILIKE $4 OR COALESCE(phone,'') ILIKE $4)`; }
  return (await db.query<Row>(`SELECT ${CUSTOMER} FROM clients WHERE company_id = $1${filter} ORDER BY updated_at DESC, id DESC LIMIT $2 OFFSET $3`, values)).rows;
}
export async function readCustomer(db: Client, companyId: string, id: string) {
  const found = (await db.query<Row>(`SELECT ${CUSTOMER} FROM clients WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
  if (!found) return null;
  const properties = (await db.query<Row>(`SELECT ${PROPERTY} FROM properties WHERE client_id = $1 AND company_id = $2 ORDER BY updated_at DESC, id DESC LIMIT $3`, [id, companyId, CUSTOMER_DETAIL_PROPERTY_LIMIT])).rows;
  return { ...found, properties };
}
/** Exact original input can replay an unedited live record; changed input, edits or deletion conflict. */
export async function createCustomerOnce(db: Client, companyId: string, actor: string, id: string, input: CustomerInput) {
  const v = [blank(input.email), blank(input.phone), blank(input.notes)];
  const reserved = await reserveCreation(db, companyId, 'client', id, fingerprint([input.name, ...v]));
  if (reserved === 'conflict') return { row: null, replay: true };
  if (reserved === 'replay') {
    const existing = (await db.query<Row>(`SELECT ${CUSTOMER} FROM clients WHERE id = $1 AND company_id = $2 AND updated_at = created_at`, [id, companyId])).rows[0];
    const same = existing && existing.name === input.name && existing.email === v[0] && existing.phone === v[1] && existing.notes === v[2];
    return { row: same ? existing : null, replay: true };
  }
  const inserted = (await db.query<Row>(`INSERT INTO clients (id, company_id, name, email, phone, notes) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${CUSTOMER}`, [id, companyId, input.name, ...v])).rows[0];
  if (inserted) return { row: await recordCustomerMutation(db, actor, companyId, 'client.create', inserted), replay: false };
  return { row: null, replay: false };
}
export async function updateCustomer(db: Client, companyId: string, actor: string, id: string, patch: Record<string, unknown>) {
  const values: unknown[] = [id, companyId];
  const row = (await db.query<Row>(`UPDATE clients SET ${assignments(patch, ['name', 'email', 'phone', 'notes'], values)} WHERE id = $1 AND company_id = $2 RETURNING ${CUSTOMER}`, values)).rows[0];
  return recordCustomerMutation(db, actor, companyId, 'client.update', row);
}
export async function deleteCustomer(db: Client, companyId: string, actor: string, id: string) {
  const row = (await db.query<Row>('DELETE FROM clients WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId])).rows[0];
  return recordCustomerMutation(db, actor, companyId, 'client.delete', row);
}
export async function listProperties(db: Client, companyId: string, clientId: string, { limit, offset }: { limit: number; offset: number }) {
  const parent = (await db.query<Row>('SELECT id FROM clients WHERE id = $1 AND company_id = $2', [clientId, companyId])).rows[0];
  if (!parent) return null;
  return (await db.query<Row>(`SELECT ${PROPERTY} FROM properties WHERE client_id = $1 AND company_id = $2 ORDER BY updated_at DESC, id DESC LIMIT $3 OFFSET $4`, [clientId, companyId, limit, offset])).rows;
}
export async function createPropertyOnce(db: Client, companyId: string, actor: string, clientId: string, id: string, input: PropertyInput) {
  const parent = (await db.query<Row>('SELECT id FROM clients WHERE id = $1 AND company_id = $2', [clientId, companyId])).rows[0];
  if (!parent) return { row: null, missing: true, replay: false };
  const v = [blank(input.name), input.address, blank(input.city), blank(input.state), blank(input.zip), blank(input.notes)];
  const reserved = await reserveCreation(db, companyId, 'property', id, fingerprint([clientId.toLowerCase(), ...v]));
  if (reserved === 'conflict') return { row: null, missing: false, replay: true };
  if (reserved === 'replay') {
    const existing = (await db.query<Row>(`SELECT ${PROPERTY} FROM properties WHERE id = $1 AND company_id = $2 AND client_id = $3 AND updated_at = created_at`, [id, companyId, clientId])).rows[0];
    const same = existing && ['name', 'address', 'city', 'state', 'zip', 'notes'].every((k, i) => existing[k] === v[i]);
    return { row: same ? existing : null, missing: false, replay: true };
  }
  const inserted = (await db.query<Row>(`INSERT INTO properties (id, company_id, client_id, name, address, city, state, zip, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${PROPERTY}`, [id, companyId, clientId, ...v])).rows[0];
  if (inserted) return { row: await recordCustomerMutation(db, actor, companyId, 'property.create', inserted), missing: false, replay: false };
  return { row: null, missing: false, replay: false };
}
export async function updateProperty(db: Client, companyId: string, actor: string, clientId: string, id: string, patch: Record<string, unknown>) {
  const values: unknown[] = [id, clientId, companyId];
  const row = (await db.query<Row>(`UPDATE properties SET ${assignments(patch, ['name', 'address', 'city', 'state', 'zip', 'notes'], values)} WHERE id = $1 AND client_id = $2 AND company_id = $3 RETURNING ${PROPERTY}`, values)).rows[0];
  return recordCustomerMutation(db, actor, companyId, 'property.update', row);
}
export async function deleteProperty(db: Client, companyId: string, actor: string, clientId: string, id: string) {
  const row = (await db.query<Row>('DELETE FROM properties WHERE id = $1 AND client_id = $2 AND company_id = $3 RETURNING id', [id, clientId, companyId])).rows[0];
  return recordCustomerMutation(db, actor, companyId, 'property.delete', row);
}
