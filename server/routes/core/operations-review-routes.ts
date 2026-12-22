import type {Express,Request,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {searchOperations} from "../../modules/business/operations-review/search-store.mjs";
import {readExceptionSummary,readExceptionPage} from "../../modules/business/operations-review/exception-store.mjs";
import {readActivity} from "../../modules/business/operations-review/activity-store.mjs";
import {logger} from "../../utils/logger";
const offset=z.string().regex(/^(?:0|[1-9][0-9]{0,3}|10000)$/).transform(Number).optional();
const search=z.object({q:z.string().min(2).max(80),kind:z.enum(["all","customer","property","job","quote","invoice"]).optional(),offset}).strict();
const exception=z.object({bucket:z.enum(["completed_unbilled","invoice_overdue","visit_past_scheduled","visit_unassigned","open_job_no_visit","quote_past_expiry","quote_expiring","invoice_draft"]),offset}).strict();
const activity=z.object({kind:z.enum(["all","job_created","job_completed","quote_created","quote_sent","visit_arrived","visit_completed","invoice_created","invoice_issued","payment_recorded"]).optional(),days:z.enum(["7","14","30"]).transform(Number).optional(),offset}).strict();
function checked<T>(s:z.ZodType<T>,v:unknown):T{const p=s.safeParse(v);if(!p.success)throw new BusinessHttpError(400,"Invalid operations review request");return p.data;}
export function registerOperationsReviewRoutes(app:Express){
 if(process.env.OPERATIONS_REVIEW_ENABLED!=="true")return;
 const transact=(co:string,fn:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,co,fn);
 function get<I>(path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,i:I)=>Promise<unknown>){
  const handler=businessHandler({transact,parse,run,log:(error:unknown)=>logger.error("[Operations review] request failed",error)});
  app.get("/api/desk/business/operations-review"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 get("/search",req=>checked(search,req.query),(c,co,i)=>searchOperations(c,co,i.q,i.kind??"all",i.offset??0));
 get("/exceptions",req=>checked(z.object({}).strict(),req.query),(c,co)=>readExceptionSummary(c,co));
 get("/exceptions/items",req=>checked(exception,req.query),(c,co,i)=>readExceptionPage(c,co,i.bucket,i.offset??0));
 get("/activity",req=>checked(activity,req.query),(c,co,i)=>readActivity(c,co,i.kind??"all",i.days??7,i.offset??0));
}
