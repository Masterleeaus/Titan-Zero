/** Quotes and invoices are part of the paid plans (owner decision, 20 December 2026). The check reads the
 * canonical commercial grant on the same tenant connection; it never infers a plan from a price. */
import { decodeCommercialGrant, usableCommercialGrant } from '../../workforce/runtime/commercial-entitlement.ts';
import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';

export async function businessHasPaidPlan(companyId: string, client: Pick<TenantQueryClient, 'query'>): Promise<boolean> {
  const result = await client.query('SELECT * FROM public.company_ai_commercial_grants($1::uuid)', [companyId]);
  return usableCommercialGrant(decodeCommercialGrant(companyId, result.rows));
}
