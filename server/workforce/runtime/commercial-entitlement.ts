/**
 * #707/#1089: fail-closed reader of explicit company-bound commercial grants.
 * Proposed catalogue metadata contract; no legacy price/name inference or automatic backfill.
 * Read-only foundation: no provider dispatch, budget reservation, credential selection or billing activation.
 */
import type { EntitlementQuery } from './paid-plan-entitlement.ts';

export const COMMERCIAL_CATALOGUE_VERSION = '2026-12-19' as const;
export type CommercialTier = 'assistant' | 'agent_team';
export type AiFunding = 'managed' | 'byok';
export type CommercialOrigin = 'native' | 'plugin';
export type CommercialGrant = Readonly<{
  companyId: string;
  subscriptionId: string;
  planId: string;
  tier: CommercialTier;
  funding: AiFunding;
  origin: CommercialOrigin;
  currency: 'AUD';
  catalogueVersion: typeof COMMERCIAL_CATALOGUE_VERSION;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const validId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 255 && v.trim() === v;

// One current subscription per company. Duplicate or ambiguous active grants are denied,
// even if they would appear to describe the same tier. Provisioning must reconcile duplicates.
export const COMMERCIAL_GRANT_SQL = `SELECT DISTINCT s.id AS subscription_id, p.id AS plan_id,
  s.company_id::text AS company_id, p.features AS features
FROM public.user_company_memberships m
JOIN public.users u ON u.id=m.user_id AND u.is_active=true AND u.is_deleted=false
JOIN public.user_subscriptions s ON s.user_id=m.user_id AND s.company_id=m.company_id
JOIN public.plans p ON p.id=s.plan_id
WHERE m.company_id=$1::uuid AND m.role='owner'
  AND s.status='active' AND s.current_period_start <= $2 AND s.current_period_end > $2
  AND p.is_active=true AND lower(p.name) <> 'free'
  AND (p.monthly_price>0 OR COALESCE(p.yearly_price,0)>0)
LIMIT 2`;

export function decodeCommercialGrant(companyId: string, rows: unknown): CommercialGrant | null {
  if (typeof companyId !== 'string' || !UUID.test(companyId) || !Array.isArray(rows) || rows.length !== 1) return null;
  const row: unknown = rows[0];
  if (!isRecord(row) || typeof row.company_id !== 'string' ||
      row.company_id.toLowerCase() !== companyId.toLowerCase() ||
      !validId(row.subscription_id) || !validId(row.plan_id) || !isRecord(row.features)) return null;
  const meta = row.features.titan_zero_commercial;
  if (!isRecord(meta) || meta.catalogue_version !== COMMERCIAL_CATALOGUE_VERSION ||
      (meta.tier !== 'assistant' && meta.tier !== 'agent_team') ||
      (meta.funding !== 'managed' && meta.funding !== 'byok') ||
      (meta.origin !== 'native' && meta.origin !== 'plugin') || meta.currency !== 'AUD') return null;
  return Object.freeze({
    companyId: companyId.toLowerCase(), subscriptionId: row.subscription_id, planId: row.plan_id,
    tier: meta.tier, funding: meta.funding, origin: meta.origin, currency: 'AUD',
    catalogueVersion: COMMERCIAL_CATALOGUE_VERSION,
  });
}

/** Owner decision (Jason, 23 December 2026, #710): one paid plan covers AI in the app and
 * in the Front Desk plugin, from one company monthly budget, however it was bought.
 * A grant's origin says only where it was sold. Plugin checkout sells BYOK only, so a
 * plugin-origin managed plan is never a usable grant on any surface.
 */
export function usableCommercialGrant(grant: CommercialGrant | null): grant is CommercialGrant {
  return !!grant && (grant.origin === 'native' || grant.funding === 'byok');
}

/** Phone, voice and missed-call features stay excluded for plugin-bought plans (#707, #1014),
 * even though their AI now works in the app. Any voice or phone gate must use this. */
export function commercialGrantAllowsVoice(grant: CommercialGrant | null): boolean {
  return usableCommercialGrant(grant) && grant.origin === 'native';
}

export function createCommercialEntitlementReader(deps: { db: EntitlementQuery; now?: () => Date }) {
  const now = deps.now ?? (() => new Date());
  return Object.freeze({
    async resolve(companyId: string): Promise<CommercialGrant | null> {
      if (typeof companyId !== 'string' || !UUID.test(companyId)) return null;
      try {
        const at = now();
        if (!(at instanceof Date) || !Number.isFinite(at.getTime())) return null;
        const result = await deps.db.query(COMMERCIAL_GRANT_SQL, [companyId, at]);
        return decodeCommercialGrant(companyId, result.rows);
      } catch { return null; }
    },
  });
}

/** Explicit internal Titan cost ceiling; no approved default or advertised allowance.
 * BYOK never receives Titan-funded spend. Team includes Assistant, not an additive allowance.
 * This value alone is not a ledger, provider-currency conversion or dispatch permission.
 */
export function managedMonthlyAllowanceAudMicros(grant: CommercialGrant | null, approved?: Readonly<Partial<Record<CommercialTier, number>>>): number {
  if (!grant || grant.currency !== 'AUD' || grant.catalogueVersion !== COMMERCIAL_CATALOGUE_VERSION || grant.funding !== 'managed') return 0;
  if (grant.tier !== 'assistant' && grant.tier !== 'agent_team') return 0;
  const cap = approved?.[grant.tier];
  const approvedMaximum = grant.tier === 'assistant' ? 20_000_000 : 50_000_000;
  return typeof cap === 'number' && Number.isSafeInteger(cap) && cap > 0 && cap <= approvedMaximum ? cap : 0;
}
