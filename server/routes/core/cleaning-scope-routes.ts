import type {Express,Request,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {scopeServices,scopeTemplates,previewRevision} from "../../modules/business/cleaning-scope/scope-store.mjs";
import {publishRevision} from "../../modules/business/cleaning-scope/revision-write.mjs";
import {logger} from "../../utils/logger";
const uid=z.string().uuid(),version=z.number().int().min(1).max(2147483647),offset=z.object({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional()}).strict();
const service=z.object({serviceId:uid}).strict(),template=service.extend({templateId:uid});
const save=z.object({id:uid,templateId:uid,expectedVersion:z.number().int().min(0).max(2147483646),serviceVersion:version,config:z.unknown()}).strict();
const preview=z.object({version,tier:z.enum(["budget","standard","premium"]),frequency:z.enum(["once","weekly","fortnightly","monthly"]),extras:z.array(uid).max(50)}).strict();
function checked<T>(s:z.ZodType<T>,v:unknown):T{const p=s.safeParse(v);if(!p.success)throw new BusinessHttpError(400,"Invalid cleaning scope request");return p.data;}
export function registerCleaningScopeRoutes(app:Express){
 if(process.env.CLEANING_SCOPE_ENABLED!=="true")return;
 const transact=(co:string,work:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,co,work);
 function mount<I>(method:"get"|"post",path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,i:I,a:string)=>Promise<unknown>,owner=false){
  const handler=businessHandler({transact,parse,run,requiredRole:owner?"owner":null,log:(error:unknown)=>logger.error("[Cleaning scope] request failed",error)});
  app[method]("/api/desk/business/cleaning-scope"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("get","/services",req=>checked(offset,req.query),(c,co,i)=>scopeServices(c,co,i.offset??0));
 mount("get","/services/:serviceId/templates",req=>({...checked(service,req.params),...checked(offset,req.query)}),(c,co,i)=>scopeTemplates(c,co,i.serviceId,i.offset??0));
 mount("post","/services/:serviceId/templates",req=>({...checked(service,req.params),...checked(save,req.body)}),(c,co,i,a)=>publishRevision(c,co,i.serviceId,a,i),true);
 mount("post","/services/:serviceId/templates/:templateId/preview",req=>({...checked(template,req.params),...checked(preview,req.body)}),(c,co,i)=>previewRevision(c,co,i.serviceId,i.templateId,i));
}
