import type { Express, RequestHandler, Request } from "express";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken } from "../../middleware/auth";
import { withTenant, type TenantQueryClient } from "../../infrastructure/database/tenant-context";
import { businessHandler, BusinessHttpError } from "../../modules/business/business-http.mjs";
import { listInventory, createInventory, recordStockCount } from "../../modules/business/procurement/inventory-store.mjs";
import { listMaterialJobs, listJobMaterials, addJobMaterial, recordJobMaterialStatus } from "../../modules/business/procurement/job-material-store.mjs";
import { listPurchaseOrders, createPurchaseDraft, cancelPurchaseDraft } from "../../modules/business/procurement/purchase-order-store.mjs";
import { listSupplierBills, recordSupplierBill } from "../../modules/business/procurement/supplier-bill-store.mjs";
import { logger } from "../../utils/logger";

const uid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const qty=z.string().regex(/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,3})?$/);
const page=z.object({search:z.string().max(100).optional(),limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional()}).strict();
const job=z.object({jobId:uid}).strict();
const record=z.object({id:uid}).strict();
const material=z.object({id:uid,jobId:uid}).strict();
const text=(max:number)=>z.string().trim().min(1).max(max);
const opt=(max:number)=>text(max).nullable().optional();
const revision=z.string().min(1).max(40);
const item=z.object({id:uid,name:text(200),quantity:qty,reorderLevel:qty,unitLabel:text(50),sku:opt(100),storeSection:opt(100)}).strict();
const line=z.object({id:uid,name:text(200),quantity:qty,unitLabel:text(50),sku:opt(100),storeSection:opt(100)}).strict();
const count=z.object({quantity:qty,revision}).strict();
const status=z.object({status:z.enum(["needed","purchased","on_truck","not_needed"]),revision}).strict();
const draft=z.object({id:uid,supplierName:text(200),notes:opt(1000)}).strict();
const cancel=z.object({revision}).strict();
const bill=z.object({id:uid,supplierName:text(200),billNumber:text(100),amountCents:z.number().int().min(0).max(2147483647),dueDate:z.string().max(10).nullable().optional(),purchaseOrderId:uid.nullable().optional()}).strict();
function checked<T>(schema:z.ZodType<T>,value:unknown):T{
 const result=schema.safeParse(value);if(!result.success)throw new BusinessHttpError(400,"Invalid procurement request");return result.data;
}
const transact=(companyId:string,work:(client:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,companyId,work);
type Run<I>=(client:TenantQueryClient,companyId:string,input:I,actorId:string)=>Promise<unknown>;
export function registerProcurementRoutes(app:Express){
 // Disabled until candidate SQL is independently accepted, registered and deployed.
 if(process.env.PROCUREMENT_ENABLED!=="true")return;
 const prefix="/api/desk/business/procurement";
 function mount<I>(method:"get"|"post"|"patch",path:string,parse:(req:Request)=>I,run:Run<I>){
  const handler=businessHandler({transact,parse,run,log:(error:unknown)=>logger.error("[Procurement] request failed",error)});
  app[method](prefix+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("get","/inventory",req=>checked(page,req.query),(c,co,i)=>listInventory(c,co,i));
 mount("post","/inventory",req=>checked(item,req.body),(c,co,i,a)=>createInventory(c,co,a,i));
 mount("patch","/inventory/:id",req=>({...checked(record,req.params),...checked(count,req.body)}),(c,co,i,a)=>recordStockCount(c,co,a,i));
 mount("get","/jobs",req=>checked(page,req.query),(c,co,i)=>listMaterialJobs(c,co,i));
 mount("get","/jobs/:jobId/materials",req=>({...checked(job,req.params),...checked(page,req.query)}),(c,co,i)=>listJobMaterials(c,co,i.jobId,i));
 mount("post","/jobs/:jobId/materials",req=>({...checked(job,req.params),...checked(line,req.body)}),(c,co,i,a)=>addJobMaterial(c,co,a,i));
 mount("patch","/jobs/:jobId/materials/:id",req=>({...checked(material,req.params),...checked(status,req.body)}),(c,co,i,a)=>recordJobMaterialStatus(c,co,a,i));
 mount("get","/purchase-orders",req=>checked(page,req.query),(c,co,i)=>listPurchaseOrders(c,co,i));
 mount("post","/purchase-orders",req=>checked(draft,req.body),(c,co,i,a)=>createPurchaseDraft(c,co,a,i));
 mount("patch","/purchase-orders/:id",req=>({...checked(record,req.params),...checked(cancel,req.body)}),(c,co,i,a)=>cancelPurchaseDraft(c,co,a,i));
 mount("get","/supplier-bills",req=>checked(page,req.query),(c,co,i)=>listSupplierBills(c,co,i));
 mount("post","/supplier-bills",req=>checked(bill,req.body),(c,co,i,a)=>recordSupplierBill(c,co,a,i));
}
