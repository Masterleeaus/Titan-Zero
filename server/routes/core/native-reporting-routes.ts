import type {Express,RequestHandler,Request} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {readMonthlyReport} from "../../modules/business/reporting/summary-store.mjs";
import {readJobContributions} from "../../modules/business/reporting/contribution-store.mjs";
import {readReceiptEvidence} from "../../modules/business/reporting/receipt-store.mjs";
import {logger} from "../../utils/logger";
const month=z.string().regex(/^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/);
const query=z.object({month}).strict();
const paged=query.extend({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional()}).strict();
function checked<T>(schema:z.ZodType<T>,input:unknown):T{const p=schema.safeParse(input);if(!p.success)throw new BusinessHttpError(400,"Invalid business reporting query");return p.data;}
export function registerNativeReportingRoutes(app:Express){
 if(process.env.NATIVE_REPORTS_ENABLED!=="true")return;
 const transact=(companyId:string,work:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,companyId,work);
 function mount<I>(path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,input:I)=>Promise<unknown>){
  const handler=businessHandler({transact,parse,run,log:(error:unknown)=>logger.error("[Native business reports] request failed",error)});
  app.get("/api/desk/business/reports"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("/monthly",req=>checked(query,req.query),(c,co,i)=>readMonthlyReport(c,co,i.month));
 mount("/contributions",req=>checked(paged,req.query),(c,co,i)=>readJobContributions(c,co,i.month,i));
 mount("/receipts",req=>checked(paged,req.query),(c,co,i)=>readReceiptEvidence(c,co,i.month,i));
}
