/** Explicit per-pairing authorization for paid Front Desk commands.
 * All reads/writes use the canonical tenant transaction, never a supplied company
 * from the WordPress request. Re-pairing changes paired_at, invalidating the grant.
 */
import { validPaidGrantRevision, type SitePrincipal, type PaidCommand } from './paid-command.ts';
import type { InTenant, PgQuery } from './store-pg.ts';
import { validSitePairingRevision } from '../../workforce/runtime/site-model-identity.ts';

export type PaidSiteGrant = {assistant: boolean; team: boolean};
export type PaidSiteGrantView = PaidSiteGrant & {revision:string;pairedAt:string};
const ACTOR=/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/;
export type PaidSiteGrantChange = PaidSiteGrant & {revision:string};
const REVISION=/^-?\d{1,16}(?:\.\d{1,6})?:(?:none|-?\d{1,16}(?:\.\d{1,6})?)$/;
export function readGrantInput(value:unknown):PaidSiteGrantChange|null {
 if(!value || typeof value!=='object' || Array.isArray(value) || Object.getPrototypeOf(value)!==Object.prototype) return null;
 const input=value as Record<string,unknown>;
 if(Object.keys(input).length!==3 || typeof input.assistant!=='boolean' || typeof input.team!=='boolean' ||
    typeof input.revision!=='string' || !REVISION.test(input.revision)) return null;
 return {assistant:input.assistant,team:input.team,revision:input.revision};
}
async function requireGrantActor(db:PgQuery,companyId:string,actorId:string) {
 if(typeof actorId!=="string"||!ACTOR.test(actorId))throw Object.assign(Error("Site grant denied"),{code:"42501"});
 const role=await db.query("SELECT public.business_actor_role($1::uuid,$2) AS role",[companyId,actorId]);
 if(role.rows.length!==1||!["owner","admin"].includes(role.rows[0].role))
  throw Object.assign(Error("Site grant denied"),{code:"42501"});
}
export function createPaidSiteGrantStore(inTenant:InTenant) {
 // Exact database timestamps, not rounded JS dates; the revision binds both pairing and last grant write.
 const revision=`(extract(epoch from paired_at)::text || ':' || COALESCE(extract(epoch from paid_grant_updated_at)::text,'none'))`;
 const fields=`(paid_grant_paired_at IS NOT NULL AND paid_grant_paired_at=paired_at AND paid_assistant_allowed) AS assistant,
 (paid_grant_paired_at IS NOT NULL AND paid_grant_paired_at=paired_at AND paid_team_allowed) AS team, ${revision} AS revision, paired_at AS "pairedAt"`;
 const result=(rows:unknown[]):PaidSiteGrantView|null=>{
  if(rows.length!==1) return null;
  const row=rows[0] as Record<string,unknown>;
  if(typeof row.revision!=='string'||!REVISION.test(row.revision)||!(row.pairedAt instanceof Date)||!Number.isFinite(row.pairedAt.getTime()))return null;
  return {assistant:row.assistant===true,team:row.team===true,revision:row.revision,pairedAt:row.pairedAt.toISOString()};
 };
 async function allowedGeneration(principal:SitePrincipal,command:PaidCommand):Promise<string|null> {
  if(principal.kind!=='front_desk_site'||!validSitePairingRevision(principal.pairingRevision)||
    !['assistant.draft','team.start','team.status','team.lookup'].includes(command.kind)) return null;
  try {
   const grant=await inTenant(principal.companyId,async db=>{
    const rows=(await db.query(
     `SELECT ${fields} FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid
      AND site_id=$3 AND status='active' AND paired_at IS NOT NULL AND extract(epoch from paired_at)::text=$4`,
     [principal.companyId,principal.connectionId,principal.siteId,principal.pairingRevision])).rows;
    if(rows.length!==1||typeof rows[0].assistant!=='boolean'||typeof rows[0].team!=='boolean')return null;
    return result(rows);
   });
   return grant && validPaidGrantRevision(principal.pairingRevision,grant.revision) &&
     (command.kind==='assistant.draft' ? grant.assistant : grant.team) ? grant.revision : null;
  } catch { return null; }
 }
 return {
  allowedGeneration,
  async get(companyId:string,connectionId:string,actorId:string):Promise<PaidSiteGrantView|null> {
   return inTenant(companyId,async db=>{
    await requireGrantActor(db,companyId,actorId);
    return result((await db.query(
     `SELECT ${fields} FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid AND status='active' AND paired_at IS NOT NULL`,
     [companyId,connectionId])).rows);
   });
  },
  async set(companyId:string,connectionId:string,actorId:string,grant:PaidSiteGrantChange):Promise<PaidSiteGrantView|null> {
   if(!readGrantInput(grant)) return null;
   return inTenant(companyId,async db=>{
    // Active membership and connection revision are pinned in the same transaction
    // as the update and audit; no caller-supplied role or delayed route check.
    await requireGrantActor(db,companyId,actorId);
    const before=result((await db.query(
     `SELECT ${fields} FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid AND status='active' AND paired_at IS NOT NULL FOR UPDATE`,
     [companyId,connectionId])).rows);
    if(!before||before.revision!==grant.revision)return null;
    if(before.assistant===grant.assistant&&before.team===grant.team)return before;
    const saved=result((await db.query(
     `UPDATE public.tzfd_site_connections SET paid_assistant_allowed=$3,paid_team_allowed=$4,
      paid_grant_paired_at=paired_at,paid_grant_updated_at=GREATEST(clock_timestamp(),paid_grant_updated_at+interval '1 microsecond'),paid_grant_updated_by=$5
      WHERE company_id=$1::uuid AND id=$2::uuid AND status='active' AND paired_at IS NOT NULL
      AND ${revision}=$6 RETURNING ${fields}`,
     [companyId,connectionId,grant.assistant,grant.team,actorId,grant.revision])).rows);
    if(!saved)throw Error("Site grant write unavailable");
    await db.query(`INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity)
     VALUES($1::uuid,$2,'front_desk.paid_grant.set','front_desk_connection',$3,$4::jsonb,'info')`,
     [companyId,actorId,connectionId,JSON.stringify({fromAssistant:before.assistant,toAssistant:saved.assistant,fromTeam:before.team,toTeam:saved.team,revision:saved.revision})]);
    return saved;
   });
  },
  async allows(principal:SitePrincipal,command:PaidCommand):Promise<boolean> {
   return (await allowedGeneration(principal,command))!==null;
  },
 };
}
