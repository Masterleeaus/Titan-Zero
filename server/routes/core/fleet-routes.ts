// #1154: vehicle fuel and service logs. Tables and audit actions come from migration 0082.
// Mounted from server/routes.ts; stays off unless BUSINESS_ASSETS_ENABLED and BUSINESS_FLEET_ENABLED are both "true".
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../../db';
import { authenticateToken } from '../../middleware/auth';
import { withTenant } from '../../infrastructure/database/tenant-context';
import { businessHandler, BusinessHttpError } from '../../modules/business/business-http.mjs';
import { readFleetOverview,recordFuel,recordService } from '../../modules/business/fleet-store.mjs';
import { logger } from '../../utils/logger';
const empty=z.object({}).strict();
const params=z.object({assetId:z.string().uuid()}).strict();
const km=z.number().int().min(0).max(10000000).nullable();
const fuel=z.object({id:z.string().uuid(),filledAt:z.string().max(24),odometerKm:km,fuelMl:z.number().int().min(1).max(1000000),isFullTank:z.boolean(),odometerSuspect:z.boolean()}).strict();
const service=z.object({id:z.string().uuid(),servicedOn:z.string().max(10),serviceType:z.string().max(64),odometerKm:km,odometerSuspect:z.boolean()}).strict();
const overview=z.object({asOf:z.string().max(10)}).strict();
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
}
