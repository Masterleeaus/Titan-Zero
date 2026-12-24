/**
 * Qualified voice calls go to the one native Lead Inbox (#1358). The old CRM list is retired, so a
 * call that qualifies as a lead is saved here with source `call` and the call's engine and id as its
 * reference: a repeat for the same call creates nothing, and the same email or phone links to the
 * existing customer lead, like every other source.
 */
import { normalizeLead, type CanonicalLead } from './lead-intake.ts';
import type { LeadInboxStore, SaveLeadResult } from './intake-lead-store.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE = 4_000;

export type CallForLead = {
  id: string;
  engine: string;
  companyId?: string | null;
  phoneNumber?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  company?: string | null;
  aiSummary?: string | null;
  callDirection?: string | null;
  campaignId?: string | null;
};
export type CallQualification = { category?: string | null; nextAction?: string | null };

const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function normalizeCallDirection(value: unknown): 'incoming' | 'outgoing' | undefined {
  const direction = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (direction === 'incoming' || direction === 'inbound') return 'incoming';
  if (direction === 'outgoing' || direction === 'outbound') return 'outgoing';
  return undefined;
}

/** The Lead Inbox lead for a qualified call, or null when the call can't be one. */
export function leadFromCall(call: CallForLead, qualification: CallQualification, receivedAt: Date): CanonicalLead | null {
  if (!call || typeof call.id !== 'string' || !call.id || !clean(call.engine)) return null;
  const ref = ('call:' + call.engine + ':' + call.id).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 128);
  const phone = clean(call.phoneNumber);
  const email = clean(call.email);
  const name = [clean(call.firstName), clean(call.lastName)].filter(Boolean).join(' ') || clean(call.company) || phone || 'Caller';
  const direction = normalizeCallDirection(call.callDirection);
  const kind = call.campaignId ? 'Campaign call' : direction === 'outgoing' ? 'Outgoing call' : direction === 'incoming' ? 'Incoming call' : 'Call';
  const parts = [kind, clean(call.aiSummary), clean(qualification?.category) ? 'Category: ' + clean(qualification.category) : undefined,
    clean(qualification?.nextAction) ? 'Next step: ' + clean(qualification.nextAction) : undefined].filter(Boolean);
  const result = normalizeLead('call', { name: name.slice(0, 120), phone, email, message: parts.join('. ').slice(0, MAX_MESSAGE), sourceRef: ref }, receivedAt);
  return 'lead' in result ? result.lead : null;
}

/** Saves a qualified call to the company's Lead Inbox. Calls with no company or no usable contact are skipped. */
export async function saveCallLead(store: Pick<LeadInboxStore, 'save'>, call: CallForLead, qualification: CallQualification, receivedAt: Date = new Date()): Promise<SaveLeadResult | null> {
  if (typeof call?.companyId !== 'string' || !UUID.test(call.companyId)) return null;
  const lead = leadFromCall(call, qualification, receivedAt);
  return lead ? store.save(call.companyId.toLowerCase(), lead) : null;
}
