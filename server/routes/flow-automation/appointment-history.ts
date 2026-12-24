/** #1351: legacy flow appointments are historical owner records, not an alternate booking authority. */
import type { Router, Response } from "express";
import { pool } from "../../db";
import { withTenant, type TenantPool, type TenantQueryClient } from "../../infrastructure/database/tenant-context";
import type { HybridAuthRequest } from "../../middleware/hybrid-auth";
import { getCompanyScope } from "../../middleware/company-scope";
import { LEGACY_APPOINTMENT_HELD_CODE, LEGACY_APPOINTMENT_HELD_MESSAGE } from "../../modules/comms/legacy-appointment-hold";
import { logger } from "../../utils/logger";

type Transact = <T>(companyId:string, run:(db:TenantQueryClient)=>Promise<T>)=>Promise<T>;
const currentTransact:Transact=(companyId,run)=>withTenant(pool as unknown as TenantPool,companyId,run);
const PAGE_LIMIT=100;
const STATUS = new Set(["scheduled","confirmed","completed","rescheduled","cancelled"]);
class HistoryAccessDenied extends Error {}
function principal(req:HybridAuthRequest,res:Response) {
  if(typeof req.userId!=="string"||!req.userId||req.user?.id!==req.userId){res.status(401).json({error:"Authentication required"});return null;}
  let companyId:string;
  try { companyId=getCompanyScope(req); } catch { res.status(403).json({error:"Company scope required"});return null; }
  return {companyId,actorId:req.userId};
}
function historyPrincipal(req:HybridAuthRequest,res:Response) {
  const scope=principal(req,res);
  if(!scope)return null;
  // Hybrid legacy team sessions substitute a parent's ID. They cannot read the
  // parent's historical customer records. Native membership is checked below.
  if(req.isTeamMember!==false){res.status(403).json({error:"Native company owner or administrator required for legacy appointment history."});return null;}
  return scope;
}
async function verifyHistoryRole(db:TenantQueryClient,companyId:string,actorId:string) {
  const roles=(await db.query<{role:string}>("SELECT public.business_actor_role($1::uuid,$2::text) AS role",[companyId,actorId])).rows;
  if(roles.length!==1||!["owner","admin"].includes(roles[0].role))throw new HistoryAccessDenied();
}
function validDate(value:unknown):value is string {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function parseQuery(query:HybridAuthRequest["query"]) {
  if(Object.keys(query).some(key=>!["startDate","endDate","status","offset"].includes(key)))return null;
  const {startDate,endDate,status,offset}=query;
  if((startDate!==undefined&&!validDate(startDate))||(endDate!==undefined&&!validDate(endDate))||
    (typeof startDate==="string"&&typeof endDate==="string"&&startDate>endDate)||
    (status!==undefined&&(typeof status!=="string"||!STATUS.has(status)))||
    (offset!==undefined&&(typeof offset!=="string"||!/^\d{1,7}$/.test(offset)||Number(offset)>1000000)))return null;
  return {startDate:typeof startDate==="string"?startDate:null,endDate:typeof endDate==="string"?endDate:null,
    status:typeof status==="string"?status:null,offset:typeof offset==="string"?Number(offset):0};
}
const LEGACY_COLUMNS = 'id,company_id::text AS "companyId",user_id AS "userId",call_id AS "callId",contact_name AS "contactName",contact_phone AS "contactPhone",contact_email AS "contactEmail",appointment_date::text AS "appointmentDate",appointment_time::text AS "appointmentTime",appointment_date::text||\'T\'||appointment_time::text AS "scheduledFor",duration,service_name AS "serviceName",status,notes,status_reason AS "statusReason",created_at AS "createdAt",updated_at AS "updatedAt"';
function holdMutation(req:HybridAuthRequest,res:Response) {
  if(!principal(req,res))return;
  res.status(410).json({error:LEGACY_APPOINTMENT_HELD_MESSAGE,code:LEGACY_APPOINTMENT_HELD_CODE});
}
export function registerAppointmentHistoryRoutes(router:Router,transact:Transact=currentTransact):void {
  router.get("/appointments",async(req:HybridAuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","private, no-store");
    const scope=historyPrincipal(req,res);if(!scope)return;
    const filters=parseQuery(req.query);
    if(!filters)return res.status(400).json({error:"Invalid history filters"});
    try {
      const rows=await transact(scope.companyId,async db=>{
        await verifyHistoryRole(db,scope.companyId,scope.actorId);
        return (await db.query('SELECT '+LEGACY_COLUMNS+' FROM public.appointments WHERE company_id=$1::uuid AND user_id=$2 AND ($3::date IS NULL OR appointment_date >= $3::date) AND ($4::date IS NULL OR appointment_date <= $4::date) AND ($5::text IS NULL OR status=$5) ORDER BY appointment_date DESC,appointment_time DESC,id DESC LIMIT $6 OFFSET $7',
          [scope.companyId,scope.actorId,filters.startDate,filters.endDate,filters.status,PAGE_LIMIT,filters.offset])).rows;
      });
      return res.json(rows);
    }catch(error){
      if(error instanceof HistoryAccessDenied)return res.status(403).json({error:"Native company owner or administrator required for legacy appointment history."});
      logger.error("[Legacy appointment history] read failed",{name:error instanceof Error?error.name:"Error"});
      return res.status(500).json({error:"Appointment history unavailable"});
    }
  });
  router.get("/appointment-settings",async(req:HybridAuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","private, no-store");
    const scope=historyPrincipal(req,res);if(!scope)return;
    if(Object.keys(req.query).length)return res.status(400).json({error:"Invalid history filters"});
    try {
      const rows=await transact(scope.companyId,async db=>{
        await verifyHistoryRole(db,scope.companyId,scope.actorId);
        return (await db.query('SELECT id,allow_overlapping AS "allowOverlap",buffer_minutes AS "bufferTime",sync_to_google_calendar AS "syncToGoogleCalendar",created_at AS "createdAt",updated_at AS "updatedAt" FROM public.appointment_settings WHERE company_id=$1::uuid AND user_id=$2 LIMIT 1',[scope.companyId,scope.actorId])).rows;
      });
      return res.json({readOnly:true,settings:rows[0]??null});
    }catch(error){
      if(error instanceof HistoryAccessDenied)return res.status(403).json({error:"Native company owner or administrator required for legacy appointment history."});
      logger.error("[Legacy appointment history] settings read failed",{name:error instanceof Error?error.name:"Error"});
      return res.status(500).json({error:"Appointment history unavailable"});
    }
  });
  // Deliberately no legacy writer is registered, including external calendar
  // operations. These exact routes remain recognizable to old callers as held.
  router.post("/appointments",holdMutation);
  router.patch("/appointments/:id",holdMutation);
  router.post("/appointments/:id/sync-calendar",holdMutation);
  router.delete("/appointments/:id",holdMutation);
  router.put("/appointment-settings",holdMutation);
  router.post("/appointments/sync",holdMutation);
}
