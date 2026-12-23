/** #707/#1089: signed plugin wire uses the live explicit company-bound
 * commercial subscription grant. One paid plan covers the app and Front Desk
 * (owner decision, 23 December 2026): an app-bought plan, managed or BYOK, gives
 * the plugin the same tier; plugin checkout sells BYOK only, so a plugin-origin
 * managed entry still enables nothing. The legacy platform Admin plan projection is
 * retained for history only; it cannot grant a paid capability.
 */
import { withTenant, type TenantPool } from "../../infrastructure/database/tenant-context.ts";
import { COMMERCIAL_CATALOGUE_VERSION, decodeCommercialGrant, usableCommercialGrant, type CommercialGrant } from "../../workforce/runtime/commercial-entitlement.ts";
import type { PlanLevel } from "./contract.ts";

export function pluginGrantLevel(companyId:string,grant:CommercialGrant|null):PlanLevel {
  if (!usableCommercialGrant(grant) || grant.companyId!==companyId.toLowerCase() ||
      grant.catalogueVersion!==COMMERCIAL_CATALOGUE_VERSION || grant.currency!=="AUD" ||
      !grant.subscriptionId || !grant.planId) return "free";
  if(grant.tier==="assistant"||grant.tier==="agent_team")return grant.tier;
  return "free";
}

export function createPluginCommercialEntitlement(pool:TenantPool) {
  /** Errors remain errors (503 for the wire check), not a cached Free
   * downgrade. Null, ambiguous or invalid grant is never paid. */
  return async (companyId:string):Promise<CommercialGrant|null>=>withTenant(pool,companyId,async db=>{
    const {rows}=await db.query("SELECT * FROM public.company_ai_commercial_grants($1::uuid)",[companyId]);
    const grant=decodeCommercialGrant(companyId,rows);
    return pluginGrantLevel(companyId,grant)==="free"?null:grant;
  },{appRole:"desk_app"});
}
