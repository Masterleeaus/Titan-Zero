// #1153: serialized asset register. Tables and audit actions come from migration 0082.
// Mounted from server/routes.ts; stays off unless BUSINESS_ASSETS_ENABLED=true.
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../../db';
import { authenticateToken } from '../../middleware/auth';
import { withTenant } from '../../infrastructure/database/tenant-context';
import { businessHandler, BusinessHttpError } from '../../modules/business/business-http.mjs';
import { listAssets, readAsset, registerAsset, changeAssetCondition } from '../../modules/business/asset-register.mjs';
import { issueEquipment, returnEquipment, listEquipmentCustody } from '../../modules/business/asset-custody-store.mjs';
import { logger } from '../../utils/logger';

const empty=z.object({}).strict();
const assetId=z.object({assetId:z.string().uuid()}).strict();
const type=z.enum(['equipment','vehicle','tool','ppe_reusable','container','other']);
const condition=z.enum(['unknown','new','good','fair','poor','damaged','unserviceable']);
const lifecycle=z.enum(['registered','available','assigned','in_service','maintenance_due','under_maintenance','damaged','lost','retired']);
const registration=z.object({assetId:z.string().uuid(),assetType:type,name:z.string().trim().min(1).max(200),serialNumber:z.string().trim().min(1).max(128).nullable().optional(),conditionState:condition.optional()}).strict();
const conditionUpdate=z.object({expectedVersion:z.number().int().min(1).max(2147483646),conditionState:condition}).strict();
const list=z.object({assetType:type.optional(),lifecycleState:lifecycle.optional(),limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional()}).strict();
function checked<T>(schema:z.ZodType<T>,value:unknown):T {
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new BusinessHttpError(400,'Invalid asset request');
 return parsed.data;
}
export function registerAssetRegisterRoutes(app:Express):void {
 // Default off, including after the route registry is connected.
 if(process.env.BUSINESS_ASSETS_ENABLED!=='true')return;
 const common={transact:(companyId:string,work:any)=>withTenant(pool,companyId,work),log:(error:unknown)=>logger.error('[Asset register] request failed',error)};
 const auth=authenticateToken as RequestHandler;
 const noStore:RequestHandler=(_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();};
 const prefix='/api/desk/business/assets';
 app.get(prefix,auth,noStore,businessHandler({...common,parse:req=>checked(list,req.query),run:(client,companyId,input)=>listAssets(client,companyId,input)}) as RequestHandler);
 app.get(prefix+'/:assetId',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return checked(assetId,req.params);},run:(client,companyId,input)=>readAsset(client,companyId,input.assetId)}) as RequestHandler);
 app.post(prefix,auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return checked(registration,req.body);},run:async(client,companyId,{assetId,...fields})=>{
 const result=await registerAsset(client,companyId,assetId,fields);
 if(!result)throw new BusinessHttpError(409,'Asset registration requires reconciliation');
 return result;
 },action:'business.asset.register',resource:data=>data.id}) as RequestHandler);
 app.patch(prefix+'/:assetId/condition',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(assetId,req.params),...checked(conditionUpdate,req.body)};},run:async(client,companyId,input)=>{
 const result=await changeAssetCondition(client,companyId,input.assetId,input.expectedVersion,input.conditionState);
 if(!result)throw new BusinessHttpError(409,'Asset unavailable or version/condition requires review');
 return result;
 },action:'business.asset.condition',resource:data=>data.id}) as RequestHandler);
 // Separate default-off gate: register only after custody migration is verified.
 if(process.env.BUSINESS_ASSET_CUSTODY_ENABLED==='true'){
  const issue=z.object({id:z.string().uuid(),jobId:z.string().uuid(),visitId:z.string().uuid().nullable().optional(),expectedVersion:z.number().int().min(1).max(2147483646)}).strict();
  const returned=z.object({id:z.string().uuid(),commandId:z.string().uuid(),expectedVersion:z.number().int().min(1).max(2147483646),conditionState:condition}).strict();
  const history=z.object({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional()}).strict();
  app.get(prefix+'/:assetId/custody',auth,noStore,businessHandler({...common,parse:req=>({...checked(assetId,req.params),...checked(history,req.query)}),run:(c,co,i)=>listEquipmentCustody(c,co,i.assetId,i.offset??0)}) as RequestHandler);
  app.post(prefix+'/:assetId/custody/issue',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(assetId,req.params),...checked(issue,req.body)};},run:async(c,co,{assetId,...fields})=>{
   const result=await issueEquipment(c,co,assetId,fields);if(!result)throw new BusinessHttpError(409,'Equipment custody requires reconciliation');return result;
  },action:'business.asset.custody.issue',resource:data=>data.id}) as RequestHandler);
  app.post(prefix+'/:assetId/custody/return',auth,noStore,businessHandler({...common,parse:req=>{checked(empty,req.query);return {...checked(assetId,req.params),...checked(returned,req.body)};},run:async(c,co,{assetId,...fields})=>{
   const result=await returnEquipment(c,co,assetId,fields);if(!result)throw new BusinessHttpError(409,'Equipment return requires reconciliation');return result;
  },action:'business.asset.custody.return',resource:data=>data.id}) as RequestHandler);
 }

}
