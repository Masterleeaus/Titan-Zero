/**
 * PostgreSQL lead inbox (#359), over intake_leads in migration 0036. Every query runs inside withTenant for the
 * lead's company, so row-level security applies, and the company id is also filtered on explicitly.
 */
import { transitionIntakeLead, requireLeadManager, LeadProgressionError } from './lead-progression.mjs';
import { withTenant, type TenantPool, type TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import type { CanonicalLead, LeadOrigin, LeadSource } from './lead-intake.ts';
import { clampLimit, leadDedupeKey, type LeadInboxStore, type StoredLead, type LeadLifecycleState } from './intake-lead-store.ts';

interface LeadRow {
  id: string;
  company_id: string;
  source: string;
  source_ref: string | null;
  origin: string | null;
  customer_lead_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  message: string;
  received_at: Date | string;
  lifecycle_state?: LeadLifecycleState;
  lifecycle_revision?: number;
}

function toLead(row: LeadRow): StoredLead {
  const lead: StoredLead = {
    id: row.id,
    companyId: row.company_id,
    source: row.source as LeadSource,
    name: row.name,
    message: row.message,
    receivedAt: (row.received_at instanceof Date ? row.received_at : new Date(row.received_at)).toISOString(),
    customerLeadId: row.customer_lead_id,
  };
  if (row.lifecycle_state !== undefined) lead.lifecycleState = row.lifecycle_state;
  if (row.lifecycle_revision !== undefined) lead.lifecycleRevision = row.lifecycle_revision;
  if (row.source_ref !== null) lead.sourceRef = row.source_ref;
  if (row.origin !== null) lead.origin = row.origin as LeadOrigin;
  if (row.email !== null) lead.email = row.email;
  if (row.phone !== null) lead.phone = row.phone;
  return lead;
}

async function listScoped(client: TenantQueryClient, companyId: string, limit: number, progressionEnabled: boolean) {
  const result = await client.query<LeadRow>(
    `SELECT id, company_id, source, source_ref, origin, customer_lead_id, name, email, phone, message, received_at${progressionEnabled ? ', lifecycle_state, lifecycle_revision' : ''}
       FROM intake_leads WHERE company_id = $1 ORDER BY received_at DESC LIMIT $2`,
    [companyId, clampLimit(limit)],
  );
  return result.rows.map(toLead);
}

export function createPostgresLeadInboxStore(options: { pool: TenantPool; progressionEnabled?: boolean }): LeadInboxStore {
  const pool = options?.pool;
  // Default off until migration 0066 and module release acceptance are complete.
  const progressionEnabled = (options?.progressionEnabled ?? (process.env.CUSTOMER_LIFECYCLE_ENABLED === 'true')) === true;
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('pool_required');

  return {
    async save(companyId: string, lead: CanonicalLead) {
      return withTenant(pool, companyId, async (client) => {
        if (lead.sourceRef !== undefined) {
          const existing = await client.query<{ id: string; customer_lead_id: string | null }>(
            `SELECT id, customer_lead_id FROM intake_leads WHERE company_id = $1 AND source = $2 AND source_ref = $3`,
            [companyId, lead.source, lead.sourceRef],
          );
          const row = existing.rows[0];
          if (row) return { leadId: row.id, created: false, customerLeadId: row.customer_lead_id };
        }
        const key = leadDedupeKey(lead);
        let customerLeadId: string | null = null;
        if (key !== null) {
          const first = await client.query<{ id: string; customer_lead_id: string | null }>(
            `SELECT id, customer_lead_id FROM intake_leads WHERE company_id = $1 AND dedupe_key = $2
              ORDER BY received_at, created_at LIMIT 1`,
            [companyId, key],
          );
          const row = first.rows[0];
          if (row) customerLeadId = row.customer_lead_id ?? row.id;
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO intake_leads (company_id, source, source_ref, origin, customer_lead_id, name, email, phone, message, dedupe_key, received_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (company_id, source, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
           RETURNING id`,
          [companyId, lead.source, lead.sourceRef ?? null, lead.origin ?? null, customerLeadId, lead.name, lead.email ?? null,
            lead.phone ?? null, lead.message, key, lead.receivedAt],
        );
        if (inserted.rows[0]) return { leadId: inserted.rows[0].id, created: true, customerLeadId };
        // Another request stored the same reference between the check and the insert.
        const raced = await client.query<{ id: string; customer_lead_id: string | null }>(
          `SELECT id, customer_lead_id FROM intake_leads WHERE company_id = $1 AND source = $2 AND source_ref = $3`,
          [companyId, lead.source, lead.sourceRef ?? null],
        );
        if (!raced.rows[0]) throw new Error('lead_not_saved');
        return { leadId: raced.rows[0].id, created: false, customerLeadId: raced.rows[0].customer_lead_id };
      });
    },
    async transition(companyId, actorId, leadId, input) {
      if (!progressionEnabled) throw new LeadProgressionError('progression_disabled');
      return withTenant(pool, companyId, client => transitionIntakeLead(client, companyId, actorId, leadId, input));
    },
    async list(companyId: string, limit: number) {
      return withTenant(pool, companyId, client => listScoped(client, companyId, limit, progressionEnabled));
    },
    async findForActor(companyId, actorId, leadId) {
      return withTenant(pool, companyId, async client => {
        await requireLeadManager(client, companyId, actorId);
        const result = await client.query<LeadRow>(
          `SELECT id, company_id, source, source_ref, origin, customer_lead_id, name, email, phone, message, received_at${progressionEnabled ? ', lifecycle_state, lifecycle_revision' : ''}
             FROM intake_leads WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, leadId],
        );
        return result.rows[0] ? toLead(result.rows[0]) : null;
      });
    },
    async listForActor(companyId, actorId, limit) {
      return withTenant(pool, companyId, async client => {
        await requireLeadManager(client, companyId, actorId);
        return listScoped(client, companyId, limit, progressionEnabled);
      });
    },
  };
}
