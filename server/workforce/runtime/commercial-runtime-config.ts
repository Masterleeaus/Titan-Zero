/**
 * #1089/#710: production commercial configuration, using the existing encrypted
 * connector vault and persisted workforce run identity. No implicit caps, funding,
 * domain scope, provider key, or currency conversion.
 */
import { withTenant, isCompanyId, type TenantPool } from '../../infrastructure/database/tenant-context.ts';
import { createPostgresConnectorStores } from '../../connectors/postgres-stores.ts';
import { CredentialVault } from '../../connectors/vault/credential-vault.ts';
import { createSecretBox } from '../../modules/chatbot/secrets/secret-box.ts';
import { resolveFieldTokenPolicy, validTokenCeiling, type TokenCeiling, type TokenScope, type TokenPolicyResolver } from './domain-token-policy.ts';
import { siteModelRunId, SITE_DRAFT_ROLE } from './site-model-identity.ts';
import type { CommercialProviderConfig } from './commercial-provider-policy.ts';
import { ASSISTANT_FIELD_SCOPES, ASSISTANT_BUSINESS_REVIEW_SCOPE, isAssistantDraftField } from './assistant-fields.ts';
import type { CommercialGrant, CommercialTier } from './commercial-entitlement.ts';

export const COMMERCIAL_OPENAI_CONNECTOR = 'workforce-openai';
type Env = Readonly<Record<string,string|undefined>>;
const ID=/^[A-Za-z0-9._:-]{1,128}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEAM_LEADS:Readonly<Record<string,string>>=Object.freeze({
  sales:'sales-team-lead',operations:'operations-team-lead','finance-admin':'finance-admin-team-lead'
});
type FieldScope=Readonly<Pick<TokenScope,'domain'|'action'|'field'>>;
const fieldKey=(scope:FieldScope)=>JSON.stringify([scope.domain,scope.action,scope.field]);
// Bounded native setup previews use a server-generated request identity and the
// same registry; they are not persisted workforce runs or tool authority.
export const SMART_TASK_OVERDUE_SETUP_SCOPE:FieldScope=Object.freeze({domain:'smart_task',action:'setup',field:'overdue_minimum'});
const SCOPES:readonly FieldScope[]=Object.freeze([
  SMART_TASK_OVERDUE_SETUP_SCOPE,
  {domain:'assistant',action:'draft',field:'response'},
  ...Object.values(ASSISTANT_FIELD_SCOPES),
  ASSISTANT_BUSINESS_REVIEW_SCOPE,
  {domain:'front_desk',action:'draft',field:'response'},
  ...Object.keys(TEAM_LEADS).map(domain=>({domain,action:'draft',field:'response'})),
]);
const scopeKeys=new Set(SCOPES.map(fieldKey));
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function textId(value:unknown):value is string{
  return typeof value==='string'&&ID.test(value);
}
function actorId(value:unknown):value is string{
  return typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=128;
}
function optionalCeiling(raw:string|undefined):number|undefined|null{
  if(raw===undefined)return undefined;
  if(!/^[1-9][0-9]{0,15}$/.test(raw))return null;
  const n=Number(raw);
  return Number.isSafeInteger(n)&&n>0?n:null;
}

/** Only reviewed, explicit server registry entries; absent scopes stay unavailable.
 * No live exception is accepted until a canonical receipt/approval resolver exists.
 */
export function readCommercialDomainRegistry(env:Env):Readonly<{revision:string;registry:Readonly<Record<string,TokenCeiling>>}>|null{
  const revision=env.WORKFORCE_MODEL_DOMAIN_POLICY_REVISION;
  const raw=env.WORKFORCE_MODEL_DOMAIN_POLICY_JSON;
  if(!textId(revision)||typeof raw!=='string'||raw.length>32768)return null;
  try{
    const value:unknown=JSON.parse(raw);
    if(!Array.isArray(value)||value.length===0||value.length>SCOPES.length)return null;
    const registry:Record<string,TokenCeiling>=Object.create(null);
    for(const row of value){
      if(!record(row)||Object.keys(row).length!==6||!textId(row.domain)||!textId(row.action)||!textId(row.field))return null;
      const key=fieldKey({domain:row.domain,action:row.action,field:row.field});
      if(!validTokenCeiling(row)||!scopeKeys.has(key)||Object.hasOwn(registry,key))return null;
      registry[key]=Object.freeze({maxInputTokens:row.maxInputTokens,maxOutputTokens:row.maxOutputTokens,maxTotalTokens:row.maxTotalTokens});
    }
    return Object.freeze({revision,registry:Object.freeze(registry)});
  }catch{return null;}
}

/** Classify the actual persisted text-only run and immutable creation audit.
 * Prompt text, client hints, arbitrary role names and missing/duplicate evidence
 * never choose a larger token allowance.
 */
export function persistedCommercialField(companyId:string,runId:string,row:unknown):FieldScope|null{
  if(!record(row)||row.company_id!==companyId||row.run_id!==runId||!record(row.team)||!record(row.creation))return null;
  const t=row.team,a=row.creation;
  if(!textId(t.id)||!textId(t.coordinator)||a.teamId!==t.id||a.coordinator!==t.coordinator)return null;
  const actor=a.modelRequestedBy,agent=a.modelRequestedAgent;
  const connection=a.modelSiteConnectionId,request=a.modelSiteRequestId;
  if(t.id==='front-desk-assistant'){
    if(t.coordinator!==SITE_DRAFT_ROLE||actor!==undefined||agent!==undefined||a.modelBusinessContext!==undefined||
      typeof connection!=='string'||typeof request!=='string'||
      siteModelRunId(companyId,{connectionId:connection,requestId:request})!==runId)return null;
    return {domain:'front_desk',action:'draft',field:'response'};
  }
  if(connection!==undefined||request!==undefined)return null;
  if(t.id!=='reactive-assistant'&&a.modelAssistantField!==undefined)return null;
  if(t.id==='reactive-assistant'){
    const kind=a.modelAssistantField;
    if(t.coordinator!=='assistant-draft'||!actorId(actor)||agent!==undefined||
      (a.modelBusinessContext!==undefined&&a.modelBusinessContext!==true)||
      (kind!==undefined&&(!isAssistantDraftField(kind)||a.modelBusinessContext===true)))return null;
    // Each Assistant request kind has its own limits (#474); a run without a kind keeps the generic draft scope.
    if(a.modelBusinessContext===true)return ASSISTANT_BUSINESS_REVIEW_SCOPE;
    return isAssistantDraftField(kind)?ASSISTANT_FIELD_SCOPES[kind]:{domain:'assistant',action:'draft',field:'response'};
  }
  if(!Object.hasOwn(TEAM_LEADS,t.id)||TEAM_LEADS[t.id]!==t.coordinator||
     a.modelBusinessContext!==undefined||
     (actor===undefined?agent!==undefined:!actorId(actor)||!actorId(agent)))return null;
  return {domain:t.id,action:'draft',field:'response'};
}

export function createPersistedCommercialTokenResolver(pool:TenantPool,domain:NonNullable<ReturnType<typeof readCommercialDomainRegistry>>):TokenPolicyResolver{
  return async identity=>{
    const {companyId,runId,callId}=identity;
    if(!isCompanyId(companyId)||companyId!==companyId.toLowerCase()||typeof runId!=='string'||!UUID.test(runId)||runId!==callId)return null;
    try{
      return await withTenant(pool,companyId,async db=>{
        const {rows}=await db.query<Record<string,unknown>>(
          `SELECT r.company_id::text,r.id::text AS run_id,r.team,a.data AS creation
           FROM public.workforce_runs r JOIN public.workforce_audit_events a
             ON a.company_id=r.company_id AND a.run_id=r.id AND a.kind='run.created'
           WHERE r.company_id=$1::uuid AND r.id=$2 AND r.status='running'
             AND r.budget_max_tool_calls=0 AND r.budget_tool_calls=0
           LIMIT 2`,[companyId,runId]);
        if(rows.length!==1)return null;
        const field=persistedCommercialField(companyId,runId,rows[0]);
        return field?resolveFieldTokenPolicy({...identity,...field},domain.registry,domain.revision,null,new Date()):null;
      },{appRole:'desk_app'});
    }catch{return null;}
  };
}

/** Copy only settings consumed by the priced transport/configuration. The
 * commercial credential/keyring and unrelated environment secrets never enter
 * the runtime's draft environment.
 */
export function commercialDraftEnvironment(env:Env):Record<string,string|undefined>{
  const keys=['WORKFORCE_MODEL_ENABLED','WORKFORCE_OPENAI_MODEL','WORKFORCE_MODEL_TIMEOUT_MS',
    'WORKFORCE_MODEL_REASONING_EFFORT','WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION',
    'WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION','WORKFORCE_MODEL_MAX_RUN_TOKENS','WORKFORCE_MODEL_MAX_RUN_MICROS'];
  return {...Object.fromEntries(keys.map(k=>[k,env[k]])),WORKFORCE_MODEL_COMMERCIAL_REQUIRED:'true',WORKFORCE_MODEL_DOMAIN_POLICY_REQUIRED:'true'};
}

/** Uses the pre-existing connector credential table and SecretBox. The
 * dedicated internal connector id is not a new credential store. Only the
 * live company binding and enabled setting can resolve a BYOK key.
 * Provisioning/rotation/revocation endpoints are a separate owner-authorized slice.
 */
export function createCommercialRuntimeConfig(env:Env,pool:TenantPool):Readonly<{
  commercial:CommercialProviderConfig;resolveTokenPolicy:TokenPolicyResolver;
}>|null{
  if(env.WORKFORCE_MODEL_ENABLED!=='true'||env.WORKFORCE_MODEL_PRICE_CURRENCY!=='AUD'||
    !textId(env.WORKFORCE_MODEL_PRICE_REVISION)||typeof pool?.connect!=='function')return null;
  const domain=readCommercialDomainRegistry(env);
  if(!domain)return null;
  const assistant=optionalCeiling(env.WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS);
  const team=optionalCeiling(env.WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS);
  if(assistant===null||team===null)return null;
  const managedCeilings:Partial<Record<CommercialTier,number>>={};
  if(assistant!==undefined)managedCeilings.assistant=assistant;
  if(team!==undefined)managedCeilings.agent_team=team;
  const stores=createPostgresConnectorStores({pool});
  const commercial:CommercialProviderConfig=Object.freeze({
    priceCurrency:'AUD',priceRevision:env.WORKFORCE_MODEL_PRICE_REVISION,
    managedCeilings:Object.freeze(managedCeilings),
    async managedCredential(grant:CommercialGrant){
      if(grant.funding!=='managed')return null;
      return env.WORKFORCE_MANAGED_OPENAI_API_KEY??null;
    },
    async byokCredential(grant:CommercialGrant){
      if(grant.funding!=='byok'||!isCompanyId(grant.companyId)||grant.companyId!==grant.companyId.toLowerCase())return null;
      try{
        const settings=await stores.settings.get(grant.companyId,COMMERCIAL_OPENAI_CONNECTOR);
        if(settings?.enabled!==true)return null;
        const vault=new CredentialVault(createSecretBox({env}),stores.credentials);
        const credential=await vault.load(grant.companyId,COMMERCIAL_OPENAI_CONNECTOR);
        if(credential?.type!=='api_key')return null;
        return {companyId:grant.companyId,key:credential.apiKey};
      }catch{return null;}
    }
  });
  return Object.freeze({commercial,resolveTokenPolicy:createPersistedCommercialTokenResolver(pool,domain)});
}
