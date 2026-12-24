/** #1089/#710: live company commercial admission for the canonical priced provider.
 * The restricted transaction exposes only the active company-bound grant; the same
 * company lock serializes owner caps with every reservation. Credentials are supplied
 * separately by trusted server code; no key from request data or fallback across funding.
 */
import { withTenant, isCompanyId, type TenantPool, type TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import { decodeCommercialGrant, managedMonthlyAllowanceAudMicros, usableCommercialGrant, type CommercialGrant, type CommercialOrigin, type CommercialTier } from './commercial-entitlement.ts';
import { readCompanyAiBudget } from './company-ai-budget.ts';
import type { CommercialBudgetPolicy } from './model-budget.mjs';

export interface CommercialProviderConfig {
  /** Approved conservative AUD price revision for the configured model; no automatic FX. */
  readonly priceCurrency: 'AUD';
  readonly priceRevision: string;
  readonly managedCeilings: Readonly<Partial<Record<CommercialTier, number>>>;
  /** Resolve Titan's managed credential only for the verified managed grant. */
  managedCredential(grant: CommercialGrant): Promise<string|null>;
  /** Resolve the company's own key; the returned company binding is verified again. */
  byokCredential(grant: CommercialGrant): Promise<{companyId:string; key:string}|null>;
}
export type CommercialAdmission = Readonly<{grant:CommercialGrant; policy:CommercialBudgetPolicy; revision:number}>;
const goodId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
export function validCommercialProviderConfig(config:CommercialProviderConfig|undefined):config is CommercialProviderConfig {
  return !!config&&config.priceCurrency==='AUD'&&goodId(config.priceRevision)&&
    !!config.managedCeilings&&typeof config.managedCredential==='function'&&typeof config.byokCredential==='function';
}
export function sameCommercialGrant(a:CommercialGrant,b:CommercialGrant):boolean {
  return a.companyId===b.companyId&&a.subscriptionId===b.subscriptionId&&a.planId===b.planId&&
    a.tier===b.tier&&a.funding===b.funding&&a.origin===b.origin&&a.catalogueVersion===b.catalogueVersion&&a.currency===b.currency;
}
/** Caller uses the same locked tenant client as the ledger, never an unrestricted pool read. */
export async function resolveCommercialAdmission(db:TenantQueryClient,companyId:string,origin:CommercialOrigin,
  allowance:'assistant'|'team'|'smart_task',config:CommercialProviderConfig):Promise<CommercialAdmission|null> {
  if(!isCompanyId(companyId)||companyId!==companyId.toLowerCase()||!validCommercialProviderConfig(config)||
    !['native','plugin'].includes(origin)||!['assistant','team','smart_task'].includes(allowance)) return null;
  const {rows}=await db.query<Record<string,unknown>>('SELECT * FROM public.company_ai_commercial_grants($1::uuid)',[companyId]);
  const grant=decodeCommercialGrant(companyId,rows);
  // One plan covers the app and Front Desk (owner decision, 23 December 2026): the request's
  // origin no longer has to match where the plan was bought, and funding follows the plan.
  if(!usableCommercialGrant(grant)||(allowance==='team'&&grant.tier!=='agent_team'))return null;
  const budget=await readCompanyAiBudget(db,companyId);
  if(!budget)return null;
  const managed=managedMonthlyAllowanceAudMicros(grant,config.managedCeilings);
  if(grant.funding==='managed'&&managed===0)return null;
  return Object.freeze({grant,revision:budget.revision,policy:Object.freeze({
    tier:grant.tier,funding:grant.funding,priceCurrency:config.priceCurrency,priceRevision:config.priceRevision,
    ...(budget.companyMonthlyTokens===undefined?{}:{companyMonthlyTokens:budget.companyMonthlyTokens}),
    ...(budget.companyMonthlyAudMicros===undefined?{}:{companyMonthlyAudMicros:budget.companyMonthlyAudMicros}),
    ...(grant.funding==='managed'?{managedMonthlyAudMicros:managed}:{})
  })});
}
export async function readCommercialAdmission(pool:TenantPool,companyId:string,origin:CommercialOrigin,
  allowance:'assistant'|'team'|'smart_task',config:CommercialProviderConfig):Promise<CommercialAdmission|null> {
  try{return await withTenant(pool,companyId,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[companyId]);
    return resolveCommercialAdmission(db,companyId,origin,allowance,config);
  },{appRole:'desk_app'});}catch{return null;}
}
export async function commercialCredential(grant:CommercialGrant,config:CommercialProviderConfig):Promise<string|null> {
  try{
    let key:unknown;
    if(grant.funding==='managed'){
      if(grant.origin==='plugin')return null;
      key=await config.managedCredential(grant);
    }
    else{
      const credential=await config.byokCredential(grant);
      if(!credential||credential.companyId!==grant.companyId)return null;
      key=credential.key;
    }
    return typeof key==='string'&&key.length>0&&key.length<=4096&&key.trim()===key&&!/\s/.test(key)&&![...key].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)?key:null;
  }catch{return null;}
}
