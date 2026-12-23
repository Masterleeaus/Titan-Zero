import type {Express, RequestHandler, Response} from 'express';
import type {AuthRequest} from '../../middleware/auth';
import {getCompanyScope,CompanyScopeError} from '../../middleware/company-scope.ts';
import {apiRateLimiter} from '../../middleware/rateLimiter.ts';
import type {TenantPool} from '../../infrastructure/database/tenant-context.ts';
import {createTeamMorningBriefStore} from '../../workforce/runtime/team-morning-brief.ts';
import {isKnownTimeZone} from '../../workforce/runtime/local-schedule.ts';
export const TEAM_MORNING_BRIEF_PATH='/api/workforce/team-morning-brief';
export function registerTeamMorningBriefRoutes(app:Express,deps:{pool:TenantPool;authenticate:RequestHandler;available:()=>boolean}){
 const store=createTeamMorningBriefStore(deps.pool);
 const handler=(write:boolean):RequestHandler=>async(req:AuthRequest,res:Response)=>{
  res.setHeader('Cache-Control','no-store');const actorId=req.userId;
  if(typeof actorId!=='string'||req.user?.id!==actorId){res.status(401).json({error:'authentication_required'});return;}
  try{
   const companyId=getCompanyScope(req);
   if(Object.keys(req.query).length){res.status(400).json({error:'invalid_request'});return;}
   if(!write){res.json({companyId,actorId,setting:await store.read(companyId,actorId),available:deps.available()===true});return;}
   const b=req.body;
   if(!b||Object.getPrototypeOf(b)!==Object.prototype||Object.keys(b).length!==3||typeof b.enabled!=='boolean'||!isKnownTimeZone(b.timezone)||!Object.hasOwn(b,'expectedRevision')||(b.expectedRevision!==null&&(!Number.isSafeInteger(b.expectedRevision)||b.expectedRevision<1))){res.status(400).json({error:'invalid_request'});return;}
   if(b.enabled&&deps.available()!==true){res.status(503).json({error:'schedule_unavailable'});return;}
   res.json({companyId,actorId,setting:await store.set(companyId,actorId,{enabled:b.enabled,timezone:b.timezone,expectedRevision:b.expectedRevision}),available:deps.available()===true});
  }catch(e){const code=e instanceof Error?(e as Error&{code?:string}).code:undefined;res.status(e instanceof CompanyScopeError||code==='42501'?403:code==='40001'?409:503).json({error:code==='40001'?'setting_changed':'schedule_unavailable'});}
 };
 app.get(TEAM_MORNING_BRIEF_PATH,deps.authenticate,apiRateLimiter,handler(false));app.put(TEAM_MORNING_BRIEF_PATH,deps.authenticate,apiRateLimiter,handler(true));
}
