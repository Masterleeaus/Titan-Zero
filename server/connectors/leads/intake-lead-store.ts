/**
 * Company lead inbox (#359). Holds leads that arrive from outside in the canonical shape from lead-intake.ts.
 * A lead with a source reference is stored once: sending the same reference again returns the first lead,
 * so a retried Zapier or Make step never creates a second lead.
 *
 * This file has the port and an in-memory store for tests. The PostgreSQL store is intake-lead-pg.ts.
 */
import { randomUUID } from 'node:crypto';
import { dedupeKey, type CanonicalLead } from './lead-intake.ts';

export interface StoredLead extends CanonicalLead {
  id: string;
  companyId: string;
  /** The company's first lead for the same customer, or null when this is that first lead (#358). */
  customerLeadId: string | null;
  lifecycleState?: LeadLifecycleState;
  lifecycleRevision?: number;
}

export type LeadLifecycleState = 'discovered' | 'qualified' | 'decline' | 'escalation';
export interface LeadTransitionResult { companyId: string; leadId: string; state: LeadLifecycleState; revision: number; replayed: boolean; }

export interface SaveLeadResult {
  leadId: string;
  /** False when a lead with the same source and source reference already existed. */
  created: boolean;
  /** The company's first lead for the same customer from any source, or null when this lead is the first. */
  customerLeadId: string | null;
}

export interface LeadInboxStore {
  save(companyId: string, lead: CanonicalLead): Promise<SaveLeadResult>;
  /** Newest first. Never another company's leads. */
  list(companyId: string, limit: number): Promise<StoredLead[]>;
  /** Native membership-checked list for a verified human caller. */
  listForActor?(companyId: string, actorId: string, limit: number): Promise<StoredLead[]>;
  /** Exact durable read; same native manager authority as listForActor. */
  findForActor?(companyId: string, actorId: string, leadId: string): Promise<StoredLead | null>;
  /** Durable adapter only; in-memory intake doubles do not authorize human transitions. */
  transition?(companyId: string, actorId: string, leadId: string, input: unknown): Promise<LeadTransitionResult>;
}

export const MAX_LIST = 200;

export function clampLimit(limit: unknown): number {
  const n = typeof limit === 'number' && Number.isInteger(limit) ? limit : 50;
  return Math.min(Math.max(n, 1), MAX_LIST);
}

export function leadDedupeKey(lead: CanonicalLead): string | null {
  return dedupeKey(lead) ?? null;
}

export function createMemoryLeadInboxStore(): LeadInboxStore & { all(): StoredLead[] } {
  const rows: StoredLead[] = [];
  return {
    async save(companyId, lead) {
      if (lead.sourceRef !== undefined) {
        const existing = rows.find((r) => r.companyId === companyId && r.source === lead.source && r.sourceRef === lead.sourceRef);
        if (existing) return { leadId: existing.id, created: false, customerLeadId: existing.customerLeadId };
      }
      const key = leadDedupeKey(lead);
      const first = key === null
        ? undefined
        : rows
          .filter((r) => r.companyId === companyId && leadDedupeKey(r) === key)
          .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))[0];
      const customerLeadId = first ? (first.customerLeadId ?? first.id) : null;
      const id = randomUUID();
      rows.push({ ...lead, id, companyId, customerLeadId });
      return { leadId: id, created: true, customerLeadId };
    },
    async list(companyId, limit) {
      return rows
        .filter((r) => r.companyId === companyId)
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, clampLimit(limit))
        .map((r) => ({ ...r }));
    },
    all() {
      return rows.map((r) => ({ ...r }));
    },
  };
}
