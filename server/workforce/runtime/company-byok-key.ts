/** Owner-controlled OpenAI BYOK key, using the existing 0034 credential vault.
 * Storing a key never enables calls. Key rotation disables the setting until an
 * explicit enable action validates current paid BYOK entitlement and company cap.
 * One tenant transaction + shared admission lock for settings, vault and audit.
 */
import { withTenant, type TenantPool, type TenantQueryClient } from "../../infrastructure/database/tenant-context.ts";
import { CredentialVault, type CredentialStore, type CredentialRow } from "../../connectors/vault/credential-vault.ts";
import { createSecretBox, type EnvLike } from "../../modules/chatbot/secrets/secret-box.ts";
import { decodeCommercialGrant } from "./commercial-entitlement.ts";
import { hasMandatoryMonthlyAud, readCompanyAiBudget } from "./company-ai-budget.ts";

export const COMMERCIAL_OPENAI_CONNECTOR = "workforce-openai";
export type ByokStatus = Readonly<{ stored: boolean; enabled: boolean; revision: number | null }>;
export type ByokChange =
  | { action: "store"; key: string; expectedRevision: number | null }
  | { action: "enable" | "disable" | "remove"; expectedRevision: number | null };
export class ByokError extends Error {
  constructor(readonly code: "owner_required" | "conflict" | "invalid_request" | "entitlement_required" | "budget_required" | "key_required") {
    super(code);
  }
}

export function validByokKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 &&
    value.trim() === value && !/\s/.test(value) &&
    ![...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}
function validRevision(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647);
}
export function parseByokChange(value: unknown): ByokChange | null {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const body = value as Record<string, unknown>;
  if (!Object.hasOwn(body, "action") || !Object.hasOwn(body, "expectedRevision") || !validRevision(body.expectedRevision)) return null;
  if (body.action === "store" && Reflect.ownKeys(body).length === 3 && Object.hasOwn(body, "key") && validByokKey(body.key)) {
    return { action: "store", key: body.key, expectedRevision: body.expectedRevision };
  }
  if ((body.action === "enable" || body.action === "disable" || body.action === "remove") && Reflect.ownKeys(body).length === 2) {
    return { action: body.action, expectedRevision: body.expectedRevision };
  }
  return null;
}

async function locked(db: TenantQueryClient, companyId: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))", [companyId]);
}
async function owner(db: TenantQueryClient, companyId: string, actor: string) {
  if (typeof actor !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/.test(actor)) throw new ByokError("owner_required");
  const { rows } = await db.query<{role: unknown}>("SELECT public.business_actor_role($1::uuid,$2) AS role", [companyId,actor]);
  if (rows.length !== 1 || rows[0].role !== "owner") throw new ByokError("owner_required");
}
async function status(db: TenantQueryClient, companyId: string): Promise<ByokStatus> {
  const {rows} = await db.query<{enabled: boolean | null; config: unknown; stored: boolean}>(
    `SELECT s.enabled,s.config,EXISTS(SELECT 1 FROM public.connector_credentials c WHERE c.company_id=$1::uuid AND c.connector_id=$2) AS stored
      FROM (VALUES($1::uuid,$2::varchar)) AS k(company_id,connector_id)
      LEFT JOIN public.connector_company_settings s USING(company_id,connector_id)`, [companyId,COMMERCIAL_OPENAI_CONNECTOR]);
  if (rows.length !== 1 || typeof rows[0].stored !== "boolean") throw Error("invalid BYOK status");
  const row = rows[0];
  if (row.enabled === null && row.config === null) return {stored:row.stored,enabled:false,revision:null};
  if (typeof row.enabled !== "boolean" || !row.config || typeof row.config !== "object" || Array.isArray(row.config)) throw Error("invalid BYOK settings");
  const config = row.config as Record<string,unknown>;
  const revision = Object.hasOwn(config,"revision") ? config.revision : 0;
  if (revision === null || !validRevision(revision)) throw Error("invalid BYOK revision");
  return {stored:row.stored,enabled:row.enabled && row.stored,revision};
}

/** Read only the existing configuration presence/enabled bit inside the caller's
 * locked tenant transaction. No credential loading, decryption or provider call. */
export async function readByokConfigurationPresent(db: TenantQueryClient, companyId: string): Promise<boolean> {
  return (await status(db, companyId)).enabled;
}

/** Transaction-bound storage adapter reuses the native CredentialVault's
 * encryption and tenant/connector associated data; no second credential store.
 */
function vaultFor(db: TenantQueryClient, companyId: string, env: EnvLike): CredentialVault {
  const scope=(company: string,id: string)=>{
    if (company!==companyId || id!==COMMERCIAL_OPENAI_CONNECTOR) throw Error("credential scope denied");
  };
  const store: CredentialStore = {
    async get(company,id) {
      scope(company,id);
      const {rows}=await db.query<{sealed:string;key_version:string;saved_at:Date|string}>(
        "SELECT sealed,key_version,saved_at FROM public.connector_credentials WHERE company_id=$1::uuid AND connector_id=$2",
        [company,id]);
      if (rows.length===0) return null;
      if (rows.length!==1) throw Error("invalid credential rows");
      const row=rows[0];
      return {companyId:company,connectorId:id,sealed:row.sealed,keyVersion:row.key_version,savedAt:new Date(row.saved_at).getTime()};
    },
    async put(row:CredentialRow) {
      scope(row.companyId,row.connectorId);
      await db.query(`INSERT INTO public.connector_credentials(company_id,connector_id,sealed,key_version,saved_at)
        VALUES($1::uuid,$2,$3,$4,$5) ON CONFLICT(company_id,connector_id) DO UPDATE
        SET sealed=excluded.sealed,key_version=excluded.key_version,saved_at=excluded.saved_at`,
        [row.companyId,row.connectorId,row.sealed,row.keyVersion,new Date(row.savedAt)]);
    },
    async remove(company,id) {
      scope(company,id);
      await db.query("DELETE FROM public.connector_credentials WHERE company_id=$1::uuid AND connector_id=$2",[company,id]);
    },
  };
  return new CredentialVault(createSecretBox({env}),store);
}

async function keyFor(db: TenantQueryClient, companyId: string, env: EnvLike) {
  const cred=await vaultFor(db,companyId,env).load(companyId,COMMERCIAL_OPENAI_CONNECTOR);
  return cred?.type==="api_key" && validByokKey(cred.apiKey) ? cred.apiKey : null;
}

export async function readEnabledByokKey(pool: TenantPool, companyId: string, env: EnvLike): Promise<string|null> {
  try { return await withTenant(pool,companyId,async db=>{
    await locked(db,companyId);
    const current=await status(db,companyId);
    return current.enabled ? keyFor(db,companyId,env) : null;
  },{appRole:"desk_app"}); } catch { return null; }
}

async function requireByokAdmission(db:TenantQueryClient,companyId:string) {
  const {rows}=await db.query<Record<string,unknown>>("SELECT * FROM public.company_ai_commercial_grants($1::uuid)",[companyId]);
  const grant=decodeCommercialGrant(companyId,rows);
  if (grant?.funding!=="byok") throw new ByokError("entitlement_required");
  if (!hasMandatoryMonthlyAud(await readCompanyAiBudget(db,companyId))) throw new ByokError("budget_required");
}

export function createCompanyByokKeyStore(pool:TenantPool,env:EnvLike) {
  return {
    async read(companyId:string,actor:string):Promise<ByokStatus> {
      return withTenant(pool,companyId,async db=>{
        await locked(db,companyId);await owner(db,companyId,actor);
        return status(db,companyId);
      },{appRole:"desk_app"});
    },
    async change(companyId:string,actor:string,input:ByokChange):Promise<ByokStatus> {
      if (!parseByokChange(input)) throw new ByokError("invalid_request");
      return withTenant(pool,companyId,async db=>{
        await locked(db,companyId);await owner(db,companyId,actor);
        const current=await status(db,companyId);
        if (current.revision!==input.expectedRevision || current.revision===2147483647) throw new ByokError("conflict");
        if (input.action==="store") await vaultFor(db,companyId,env).save(companyId,COMMERCIAL_OPENAI_CONNECTOR,{type:"api_key",apiKey:input.key});
        else if (input.action==="remove") {
          // Local revocation remains available if the server encryption keyring is lost.
          await db.query("DELETE FROM public.connector_credentials WHERE company_id=$1::uuid AND connector_id=$2",[companyId,COMMERCIAL_OPENAI_CONNECTOR]);
        } else if (input.action==="enable") {
          await requireByokAdmission(db,companyId);
          if (!await keyFor(db,companyId,env)) throw new ByokError("key_required");
        }
        const revision=(current.revision??0)+1,enabled=input.action==="enable";
        await db.query(`INSERT INTO public.connector_company_settings(company_id,connector_id,enabled,config,updated_at)
          VALUES($1::uuid,$2,$3,$4::jsonb,now()) ON CONFLICT(company_id,connector_id) DO UPDATE
          SET enabled=excluded.enabled,config=excluded.config,updated_at=now()`,
          [companyId,COMMERCIAL_OPENAI_CONNECTOR,enabled,JSON.stringify({revision})]);
        // 0044a's tenant-scoped audit insert shares this transaction. Never include
        // a key, sealed bytes, fingerprint, provider reply, or secret-holder ID.
        await db.query(`INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
          VALUES($1::uuid,$2,$3,'company_ai_provider_key',$4,$5::jsonb,'info')`,
          [companyId,actor,`ai.byok.${input.action}`,companyId,JSON.stringify({revision,enabled})]);
        return status(db,companyId);
      },{appRole:"desk_app"});
    },
  };
}
