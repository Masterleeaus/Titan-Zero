/** #707/#1089: signed plugin wire uses the live explicit company-bound
 * commercial subscription grant. Plugin AI is customer-funded BYOK only;
 * a managed catalogue entry must not enable included calls. The legacy platform Admin plan projection is
 * retained for history only; it cannot grant a paid capability.
 */
import { withTenant, type TenantPool } from "../../infrastructure/database/tenant-context.ts";
import { COMMERCIAL_CATALOGUE_VERSION, decodeCommercialGrant, type CommercialGrant } from "../../workforce/runtime/commercial-entitlement.ts";
import type { PlanLevel } from "./contract.ts";

export function pluginGrantLevel(companyId:string,grant:CommercialGrant|null):PlanLevel {
  if (!grant || grant.companyId!==companyId.toLowerCase() || grant.origin!=="plugin" ||
      grant.catalogueVersion!==COMMERCIAL_CATALOGUE_VERSION || grant.currency!=="AUD" ||
      grant.funding!=="byok" || !grant.subscriptionId || !grant.planId) return "free";
  if(grant.tier==="assistant"||grant.tier==="agent_team")return grant.tier;
  return "free";
}

export function createPluginCommercialEntitlement(pool:TenantPool) {
  /** Errors remain errors (503 for the wire check), not a cached Free
   * downgrade. Null/ambiguous/invalid or native-only grant is never paid. */
  return async (companyId:string):Promise<CommercialGrant|null>=>withTenant(pool,companyId,async db=>{
    const {rows}=await db.query("SELECT * FROM public.company_ai_commercial_grants($1::uuid)",[companyId]);
    const grant=decodeCommercialGrant(companyId,rows);
    return pluginGrantLevel(companyId,grant)==="free"?null:grant;
  },{appRole:"desk_app"});
}
