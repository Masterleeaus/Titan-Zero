/** Optional #1014 read-only site configuration check. Never an execution grant.
 * Separate from the deployed tzfd-entitlements/1 tier wire; no provider, checkout,
 * token counter, usage amount, credential material or background task is exposed.
 */
import { withTenant, type TenantPool } from '../database/tenant-context.ts';
import { decodeCommercialGrant, managedMonthlyAllowanceAudMicros, type CommercialGrant, type AiFunding } from '../../workforce/runtime/commercial-entitlement.ts';
import { createCommercialRuntimeConfig, readCommercialDomainRegistry, commercialDraftEnvironment } from '../../workforce/runtime/commercial-runtime-config.ts';
import { readModelPolicy } from '../../workforce/runtime/model-policy-env.ts';
import { readReasoningEffort } from '../../workforce/runtime/model-provider.ts';
import { hasMandatoryMonthlyAud, readCompanyAiBudget } from '../../workforce/runtime/company-ai-budget.ts';
import { readByokConfigurationPresent } from '../../workforce/runtime/company-byok-key.ts';
import { validSitePairingRevision } from '../../workforce/runtime/site-model-identity.ts';
import { pluginGrantLevel } from './plugin-commercial-entitlement.ts';
import { type SitePrincipal } from './paid-command.ts';
import { SITE_PATTERN, SITE_SECRET_PATTERN, SIGNATURE_WINDOW_S, lowerHeaders, signedHeaders, verifyRequestSignature, isPlanLevel, type PlanLevel } from './contract.ts';
import type { FrontDeskStore, Crypto, HttpAnswer } from './service.ts';

export const SITE_ACTIVATION_CONTRACT = 'tzfd-site-activation/1';
export const TZFD_SITE_ACTIVATION_PATH = '/api/tzfd/site-activation';
export type SiteActivationSnapshot = Readonly<{
  plan_level: PlanLevel; assistant_granted: boolean; team_granted: boolean;
  budget_configured: boolean; funding_mode: AiFunding|null; credential_configured: boolean;
}>;
const free: SiteActivationSnapshot = Object.freeze({plan_level:'free',assistant_granted:false,team_granted:false,budget_configured:false,funding_mode:null,credential_configured:false});

type Env=Readonly<Record<string,string|undefined>>;
/** Only local configuration presence. No credential resolution/decryption,
 * provider probe, spend estimate or dispatch authorization. */
export function managedSiteConfigurationPresent(env: Env, pool: TenantPool, grant: CommercialGrant): boolean {
  if(grant.funding!=='managed'||grant.origin!=='native')return false;
  const config=createCommercialRuntimeConfig(env,pool);
  const registry=readCommercialDomainRegistry(env);
  const draftEnv=commercialDraftEnvironment(env);
  if(!config || !registry?.registry[JSON.stringify(['front_desk','draft','response'])] ||
    readModelPolicy(draftEnv,'commercial').ok!==true || readReasoningEffort(draftEnv)===null ||
    managedMonthlyAllowanceAudMicros(grant,config.commercial.managedCeilings)===0)return false;
  // The same dedicated managed key as the runtime; never call the credential
  // resolver, inspect a company vault, fall back to a global key or return it.
  const key=env.WORKFORCE_MANAGED_OPENAI_API_KEY;
  return typeof key==='string'&&key.length>0&&key.length<=4096&&key.trim()===key&&!/\s/.test(key)&&
    ![...key].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127);
}

/** Same company lock as the commercial runtime and exactly the signed pairing.
 * Only the owner budget/configuration presence and eligible funding mode are read.
 * No provider credential decryption; no assertion any key is valid or budget remains.
 */
export function createSiteActivationSnapshotReader(pool: TenantPool, env:Env=process.env) {
  return async (principal: SitePrincipal): Promise<SiteActivationSnapshot|null> => {
    if (principal.kind !== 'front_desk_site' || !SITE_PATTERN.test(principal.siteId) || !validSitePairingRevision(principal.pairingRevision)) return null;
    return withTenant(pool, principal.companyId, async db => {
      // This SECURITY DEFINER function checks transaction scope and acquires the 710 lock.
      const commercial = await db.query('SELECT * FROM public.company_ai_commercial_grants($1::uuid)', [principal.companyId]);
      const grant = decodeCommercialGrant(principal.companyId, commercial.rows);
      const level = pluginGrantLevel(principal.companyId, grant);
      // Pin the current pairing and its explicit grant while reading configuration.
      // Exact epoch string (not JS milliseconds) matches the signed action principal.
      const {rows} = await db.query<{assistant: unknown; team: unknown}>(`SELECT
        COALESCE(paid_grant_paired_at=paired_at AND paid_assistant_allowed,false) AS assistant,
        COALESCE(paid_grant_paired_at=paired_at AND paid_team_allowed,false) AS team
        FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid AND site_id=$3
        AND status='active' AND paired_at IS NOT NULL AND extract(epoch from paired_at)::text=$4 FOR SHARE`,
        [principal.companyId,principal.connectionId,principal.siteId,principal.pairingRevision]);
      if (rows.length === 0) return null;
      if (rows.length !== 1 || typeof rows[0].assistant !== 'boolean' || typeof rows[0].team !== 'boolean') throw Error('Invalid site configuration');
      if (level === 'free' || !grant) return free;
      const assistant = rows[0].assistant === true;
      const team = level === 'agent_team' && rows[0].team === true;
      // Do not disclose even company setup booleans to a site without an effective grant.
      const effective=assistant||team;
      const budget=effective?hasMandatoryMonthlyAud(await readCompanyAiBudget(db,principal.companyId)):false;
      const funding=effective?grant.funding:null;
      const credential=funding==='managed'?managedSiteConfigurationPresent(env,pool,grant):
        funding==='byok'?await readByokConfigurationPresent(db,principal.companyId):false;
      return Object.freeze({plan_level:level,assistant_granted:assistant,team_granted:team,budget_configured:budget,funding_mode:funding,credential_configured:credential});
    }, {appRole:'desk_app'});
  };
}
const deny = (status: number, error: string): HttpAnswer => ({status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({error})});

export function createSiteActivationStatusService({store,crypto,readSnapshot,clock=Date.now}: {
  store: Pick<FrontDeskStore,'findActiveBySite'|'useNonce'>; crypto: Pick<Crypto,'decrypt'>;
  readSnapshot: (principal:SitePrincipal)=>Promise<SiteActivationSnapshot|null>; clock?:()=>number;
}) {
  return async (headers: Record<string,unknown>):Promise<HttpAnswer> => {
    const h=lowerHeaders(headers),site=h['x-tzfd-site']??'';
    if (h['x-tzfd-contract']!==SITE_ACTIVATION_CONTRACT) return deny(400,'contract');
    if (!SITE_PATTERN.test(site)) return deny(401,'unauthorised');
    try {
      const binding=await store.findActiveBySite(site);
      if (!binding || !validSitePairingRevision(binding.pairingRevision)) return deny(401,'unauthorised');
      const secret=crypto.decrypt(binding.secretCiphertext);
      if (!SITE_SECRET_PATTERN.test(secret)) return deny(401,'unauthorised');
      const now=Math.floor(clock()/1000),auth=verifyRequestSignature(secret,h,'',now);
      if (auth.ok === false) return deny(auth.reason==='bad_signature'?401:400,auth.reason==='bad_signature'?'unauthorised':auth.reason);
      if (!await store.useNonce(site,auth.nonce,new Date((now+2*SIGNATURE_WINDOW_S+60)*1000))) return deny(409,'replayed');
      const principal:SitePrincipal=Object.freeze({kind:'front_desk_site',companyId:binding.companyId,connectionId:binding.id,siteId:site,pairingRevision:binding.pairingRevision});
      const snapshot=await readSnapshot(principal);
      if (!snapshot) return deny(401,'unauthorised');
      if (!isPlanLevel(snapshot.plan_level) || [snapshot.assistant_granted,snapshot.team_granted,snapshot.budget_configured,snapshot.credential_configured].some(x=>typeof x!=='boolean') ||
          (snapshot.plan_level==='free'&&(snapshot.assistant_granted||snapshot.team_granted)) ||
          (snapshot.plan_level!=='agent_team'&&snapshot.team_granted) ||
          (!snapshot.assistant_granted&&!snapshot.team_granted&&(snapshot.budget_configured||snapshot.credential_configured||snapshot.funding_mode!==null)) ||
          ((snapshot.assistant_granted||snapshot.team_granted)&&snapshot.funding_mode!=='managed'&&snapshot.funding_mode!=='byok')) return deny(503,'unavailable');
      // Refuse a replacement/revocation while the signed read was in flight.
      const live=await store.findActiveBySite(site);
      if (!live || live.id!==binding.id || live.companyId!==binding.companyId || live.pairingRevision!==binding.pairingRevision || live.secretCiphertext!==binding.secretCiphertext) return deny(401,'unauthorised');
      // Construct the output field by field; never spread a DB result or arbitrary metadata.
      const body=JSON.stringify({contract:SITE_ACTIVATION_CONTRACT,site,plan_level:snapshot.plan_level,
        assistant_granted:snapshot.assistant_granted,team_granted:snapshot.team_granted,budget_configured:snapshot.budget_configured,funding_mode:snapshot.funding_mode,credential_configured:snapshot.credential_configured});
      return {status:200,headers:signedHeaders(secret,auth.nonce,body,Math.floor(clock()/1000),SITE_ACTIVATION_CONTRACT),body};
    } catch { return deny(503,'unavailable'); }
  };
}
