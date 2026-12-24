/** Provider-backed native phone management only. This gate grants no phone
 * credits, keys, provider credentials, public widget booking or call authority. */
import type {Request,Response,NextFunction} from 'express';
import {withTenant,isCompanyId,type TenantPool} from '../../infrastructure/database/tenant-context.ts';
import {decodeCommercialGrant,commercialGrantAllowsVoice} from './commercial-entitlement.ts';
import {getCompanyScope} from '../../middleware/company-scope.ts';

export type CommercialVoiceAccess=(company:string,actor:string)=>Promise<boolean>;
export function createCommercialVoiceAccess(pool:TenantPool):CommercialVoiceAccess{
 return async(company,actor)=>{
  if(!isCompanyId(company)||typeof actor!=='string'||!actor)return false;
  try{return await withTenant(pool,company,async db=>{
   // Canonical commercial lock precedes membership row pin.
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[company]);
   const role=(await db.query<{role:unknown}>('SELECT public.business_actor_role($1::uuid,$2) AS role',[company,actor])).rows[0]?.role;
   if(role!=='owner'&&role!=='admin')return false;
   const {rows}=await db.query('SELECT * FROM public.company_ai_commercial_grants($1::uuid)',[company]);
   return commercialGrantAllowsVoice(decodeCommercialGrant(company,rows));
  },{appRole:'desk_app'});}catch{return false;}
 };
}
export const productionCommercialVoiceAccess:CommercialVoiceAccess=async(company,actor)=>{
 const {pool}=await import('../../db.ts');
 return createCommercialVoiceAccess(pool as unknown as TenantPool)(company,actor);
};
export class VoiceAccessError extends Error{constructor(){super('voice_plan_required');}}
export async function requireCommercialVoiceRequest(req:Request,access:CommercialVoiceAccess):Promise<string>{
 try{
  const r=req as Request&{userId?:unknown;user?:{id?:unknown};isTeamMember?:boolean};
  // Legacy hybrid sessions borrow the parent's ID, not a verified current actor.
  if(r.isTeamMember===true||typeof r.userId!=='string'||r.user?.id!==r.userId)throw new VoiceAccessError();
  const company=getCompanyScope(req).toLowerCase();
  if(!await access(company,r.userId))throw new VoiceAccessError();
  return company;
 }catch{throw new VoiceAccessError();}
}
export function commercialVoiceGate(access:CommercialVoiceAccess){
 return async(req:Request,res:Response,next:NextFunction)=>{
  try{await requireCommercialVoiceRequest(req,access);next();}
  catch{return res.status(403).json({error:'voice_plan_required'});}
 };
}
