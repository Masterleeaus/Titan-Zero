/**
 * Moves leads from the old desk CRM list (`leads`, user-scoped, nullable company) into the native
 * Lead Inbox (`intake_leads`, company-scoped with RLS) for one company (#1358).
 *
 * - Copy, not move: the legacy row is left untouched, so the old list is still there until it is retired.
 * - Idempotent: each copy is stored with source `crm_import` and the legacy id as its source reference,
 *   so a second run finds it and creates nothing.
 * - Same customer: the Lead Inbox store links copies that share an email or phone (email wins), the same
 *   rule every other lead source uses.
 * - Reversible: `undoCrmImport` deletes only copies nobody has triaged yet (still `discovered`, revision 0).
 * - Rows with no company are never copied; they are reported for an operator to assign.
 */
import { withTenant, type TenantPool } from '../../infrastructure/database/tenant-context.ts';
import { normalizeLead, type CanonicalLead } from './lead-intake.ts';
import type { LeadInboxStore } from './intake-lead-store.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME = 120;
const MAX_MESSAGE = 4_000;
export const CRM_IMPORT_SOURCE = 'crm_import' as const;

export type CrmLeadRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  ai_summary: string | null;
  stage: string | null;
  created_at: Date | string | null;
};

const clean = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** Maps one legacy CRM row to a canonical lead, or explains why it can't be imported. */
export function mapCrmLead(row: CrmLeadRow, now: Date = new Date()): { ok: true; lead: CanonicalLead } | { ok: false; reason: string } {
  if (!row || typeof row.id !== 'string' || !UUID.test(row.id)) return { ok: false, reason: 'invalid_id' };
  const person = [clean(row.first_name), clean(row.last_name)].filter(Boolean).join(' ');
  const phone = clean(row.phone);
  const email = clean(row.email);
  const name = (person || clean(row.company) || phone || email || 'Unnamed lead').slice(0, MAX_NAME);
  const notes = [clean(row.ai_summary), row.stage && row.stage !== 'new' ? 'Old CRM stage: ' + row.stage.trim() : undefined].filter(Boolean).join('. ');
  const message = (notes || 'Imported from the old CRM list.').slice(0, MAX_MESSAGE);
  const created = row.created_at ? new Date(row.created_at) : now;
  const receivedAt = Number.isNaN(created.getTime()) ? now : created;
  const result = normalizeLead(CRM_IMPORT_SOURCE, { name, email, phone, message, sourceRef: row.id.toLowerCase() }, receivedAt);
  if ('errors' in result) return { ok: false, reason: result.errors.map(e => e.path + ': ' + e.message).join('; ') };
  return { ok: true, lead: result.lead };
}

export type CrmImportReport = {
  companyId: string;
  apply: boolean;
  found: number;
  created: number;
  alreadyImported: number;
  wouldCreate: number;
  skipped: { id: string; reason: string }[];
  unassignedCompanyCount: number;
};

type Queryable = { query<T = unknown>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };

/**
 * Reads the company's legacy CRM rows with the operator connection (the legacy table has no tenant
 * policy), then saves each through the Lead Inbox store, which writes under the company's tenant scope.
 * Without `apply` nothing is written and the report says what would happen.
 */
export async function importCrmLeads(options: { legacy: Queryable; store: LeadInboxStore; companyId: string; apply: boolean; now?: Date }): Promise<CrmImportReport> {
  const { legacy, store, companyId, apply } = options;
  if (!UUID.test(companyId)) throw new TypeError('company_id_invalid');
  const now = options.now ?? new Date();
  const rows = (await legacy.query<CrmLeadRow>(
    `SELECT id, first_name, last_name, phone, email, company, ai_summary, stage, created_at
       FROM public.leads WHERE company_id = $1::uuid ORDER BY created_at, id`, [companyId])).rows;
  const unassigned = (await legacy.query<{ n: number }>('SELECT count(*)::int AS n FROM public.leads WHERE company_id IS NULL')).rows[0]?.n ?? 0;
  const report: CrmImportReport = { companyId, apply, found: rows.length, created: 0, alreadyImported: 0, wouldCreate: 0, skipped: [], unassignedCompanyCount: unassigned };
  for (const row of rows) {
    const mapped = mapCrmLead(row, now);
    if ('reason' in mapped) { report.skipped.push({ id: String(row?.id ?? ''), reason: mapped.reason }); continue; }
    if (!apply) { report.wouldCreate++; continue; }
    const saved = await store.save(companyId, mapped.lead);
    if (saved.created) report.created++; else report.alreadyImported++;
  }
  return report;
}

/** Deletes this company's CRM copies that nobody has triaged. Triaged copies are kept and counted. */
export async function undoCrmImport(pool: TenantPool, companyId: string): Promise<{ removed: number; keptTriaged: number }> {
  if (!UUID.test(companyId)) throw new TypeError('company_id_invalid');
  return withTenant(pool, companyId, async db => {
    const removed = await db.query(
      `DELETE FROM intake_leads WHERE company_id = $1 AND source = $2 AND lifecycle_state = 'discovered' AND lifecycle_revision = 0`,
      [companyId, CRM_IMPORT_SOURCE]);
    const kept = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM intake_leads WHERE company_id = $1 AND source = $2`, [companyId, CRM_IMPORT_SOURCE]);
    return { removed: (removed as { rowCount?: number }).rowCount ?? 0, keptTriaged: kept.rows[0]?.n ?? 0 };
  });
}
