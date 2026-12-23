// #1154: vehicle fuel and service logs. Tables and audit actions come from migration 0082.
// Mounted from server/routes.ts; stays off unless BUSINESS_ASSETS_ENABLED and BUSINESS_FLEET_ENABLED are both "true".
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../../db';
import { authenticateToken } from '../../middleware/auth';
import { withTenant } from '../../infrastructure/database/tenant-context';
import { businessHandler, BusinessHttpError } from '../../modules/business/business-http.mjs';
import { readFleetOverview,recordFuel,recordService } from '../../modules/business/fleet-store.mjs';
import { readMaintenancePlans,writeMaintenancePlan } from '../../modules/business/fleet-maintenance-plan.mjs';
import { logger } from '../../utils/logger';
const empty=z.object({}).strict();
const params=z.object({assetId:z.string().uuid()}).strict();
const km=z.number().int().min(0).max(10000000).nullable();
const fuel=z.object({id:z.string().uuid(),filledAt:z.string().max(24),odometerKm:km,fuelMl:z.number().int().min(1).max(1000000),isFullTank:z.boolean(),odometerSuspect:z.boolean()}).strict();
const service=z.object({id:z.string().uuid(),servicedOn:z.string().max(10),serviceType:z.string().max(64),odometerKm:km,odometerSuspect:z.boolean()}).strict();
const overview=z.object({asOf:z.string().max(10)}).strict();
const maintenanceKey=z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const command={commandId:z.string().uuid(),expectedVersion:z.number().int().min(0).max(2147483646),isActive:z.boolean()};
const schedule=z.object({...command,serviceType:maintenanceKey,intervalKm:z.number().int().min(1).max(1000000).nullable(),intervalMonths:z.number().int().min(1).max(120).nullable()}).strict();
const renewal=z.object({...command,renewalType:maintenanceKey,dueOn:z.string().max(10)}).strict();
function checked<T>(schema:z.ZodType<T>,value:unknown):T {
 const r=schema.safeParse(value);if(!r.success)throw new BusinessHttpError(400,'Invalid fleet request');return r.data;
}
export function registerFleetRoutes(app:Express):void {
 if(process.env.BUSINESS_ASSETS_ENABLED!=='true'||process.env.BUSINESS_FLEET_ENABLED!=='true')return;
 const common={transact:(companyId:string,work:any)=>withTenant(pool,companyId,work),log:(error:unknown)=>logger.error('[Fleet] request failed',error)};
 const auth=authenticateToken as RequestHandler;
 const noStore:RequestHandler=(_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();};
 const prefix='/api/desk/business/assets/:assetId/fleet';
 app.get(prefix,auth,noStore,businessHandler({...common,parse:req=>({...checked(params,req.params),...checked(overview,req.query)}),run:(c,co,i)=>readFleetOverview(c,co,i.assetId,i.asOf)}) as RequestHandler);
 app.post(prefix+'/fuel',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(params,req.params),...checked(fuel,req.body)};},run:async(c,co,{assetId,id,...fields})=>{
 const result=await recordFuel(c,co,assetId,id,fields);if(!result)throw new BusinessHttpError(409,'Vehicle or fuel record requires reconciliation');return result;
 },action:'business.fleet.fuel.record',resource:data=>data.id}) as RequestHandler);
 app.post(prefix+'/service',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(params,req.params),...checked(service,req.body)};},run:async(c,co,{assetId,id,...fields})=>{
 const result=await recordService(c,co,assetId,id,fields);if(!result)throw new BusinessHttpError(409,'Vehicle or service record requires reconciliation');return result;
 },action:'business.fleet.service.record',resource:data=>data.id}) as RequestHandler);
 // Separate default-off gate. Enable only after the reviewed maintenance migration is registered and applied.
 if(process.env.BUSINESS_FLEET_MAINTENANCE_CONFIG_ENABLED!=='true')return;
 app.get(prefix+'/maintenance',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return checked(params,req.params);},run:(c,co,i)=>readMaintenancePlans(c,co,i.assetId)}) as RequestHandler);
 app.post(prefix+'/maintenance/schedules',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(params,req.params),...checked(schedule,req.body)};},run:async(c,co,{assetId,...fields})=>{
 const result=await writeMaintenancePlan(c,co,assetId,'schedule',fields);if(!result)throw new BusinessHttpError(409,'Vehicle or maintenance schedule requires reconciliation');return result;
 },action:'business.fleet.schedule.configure',resource:data=>data.assetId}) as RequestHandler);
 app.post(prefix+'/maintenance/renewals',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(params,req.params),...checked(renewal,req.body)};},run:async(c,co,{assetId,...fields})=>{
 const result=await writeMaintenancePlan(c,co,assetId,'renewal',fields);if(!result)throw new BusinessHttpError(409,'Vehicle or renewal requires reconciliation');return result;
 },action:'business.fleet.renewal.configure',resource:data=>data.assetId}) as RequestHandler);
}
