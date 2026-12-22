import type {Express,Request,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {listTemplates,publishTemplate} from "../../modules/business/job-intake/template-store.mjs";
import {readJobIntake,assessmentHistory} from "../../modules/business/job-intake/assessment-read.mjs";
import {recordAssessment} from "../../modules/business/job-intake/assessment-write.mjs";
import {logger} from "../../utils/logger";
const uid=z.string().uuid(),version=z.number().int().min(0).max(2147483646),empty=z.object({}).strict(),page=z.object({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional()}).strict(),parent=z.object({jobId:uid}).strict();
const template=z.object({id:uid,templateId:uid,expectedVersion:version,config:z.unknown()}).strict();
const assessment=z.object({id:uid,templateRevisionId:uid,expectedVersion:version,answers:z.record(z.string(),z.union([z.string(),z.boolean(),z.number(),z.null()])),decision:z.enum(["pending","approved","declined","site_review"]),reason:z.string().trim().min(1).max(2000)}).strict();
function checked<T>(s:z.ZodType<T>,v:unknown):T{const r=s.safeParse(v);if(!r.success)throw new BusinessHttpError(400,"Invalid intake request");return r.data;}
export function registerJobIntakeRoutes(app:Express){
 if(process.env.JOB_INTAKE_ENABLED!=="true")return;
 const transact=(co:string,fn:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,co,fn);
 function mount<I>(method:"get"|"post",path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,i:I,a:string)=>Promise<unknown>,owner=false){
  const handler=businessHandler({transact,parse,run,requiredRole:owner?"owner":null,log:(error:unknown)=>logger.error("[Job intake] request failed",error)});
  app[method]("/api/desk/business/job-intake"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("get","/templates",req=>checked(page,req.query),(c,co,i)=>listTemplates(c,co,i.offset??0));
 mount("post","/templates",req=>{checked(empty,req.query);return checked(template,req.body);},(c,co,i,a)=>publishTemplate(c,co,a,i),true);
 mount("get","/jobs/:jobId",req=>{checked(empty,req.query);return checked(parent,req.params);},(c,co,i)=>readJobIntake(c,co,i.jobId));
 mount("get","/jobs/:jobId/history",req=>({...checked(parent,req.params),...checked(page,req.query)}),(c,co,i)=>assessmentHistory(c,co,i.jobId,i.offset??0));
 mount("post","/jobs/:jobId",req=>{checked(empty,req.query);return {...checked(parent,req.params),...checked(assessment,req.body)};},(c,co,i,a)=>recordAssessment(c,co,i.jobId,a,i));
}
