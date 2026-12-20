import type {Express,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant} from "../../infrastructure/database/tenant-context";
import {logger} from "../../utils/logger";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {readJobRequirements,readJobStaffCompetencyPreview,setJobRequirement,readStaffCredentials,issueStaffCredential,revokeStaffCredential} from "../../workforce/courses/store/competency-store.mjs";
const uuid=z.string().uuid().transform(v=>v.toLowerCase());
const skill=z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const job=z.object({jobId:uuid}).strict(),staff=z.object({staffId:uuid}).strict();
const credential=z.object({staffId:uuid,credentialId:uuid}).strict();
const empty=z.object({}).strict();
const requirement=z.object({skillCode:skill,required:z.boolean(),expectedVersion:z.number().int().min(0).max(2147483646)}).strict();
const issue=z.object({id:uuid,skillCode:skill,evidenceRef:z.string().trim().min(1).max(200),expiresAt:z.string().datetime({offset:true}).transform(v=>new Date(v)),attested:z.literal(true)}).strict();
function checked<T>(schema:z.ZodType<T>,value:unknown):T{
 const result=schema.safeParse(value);
 if(!result.success)throw new BusinessHttpError(400,"Invalid competency request");
 return result.data;
}
export function registerWorkforceCompetencyRoutes(app:Express):void{
 if(process.env.WORKFORCE_COMPETENCY_ENABLED!=="true")return;
 const prefix="/api/desk/business/competency";
 const transact=(company,work)=>withTenant(pool,company,work);
 const noStore:RequestHandler=(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();};
 const log=error=>logger.error("[Workforce competency] request failed",error);
 const mount=(method:"get"|"put"|"post",path,parse,run,action=null,resource=null)=>{
  app[method](prefix+path,noStore,authenticateToken as RequestHandler,businessHandler({transact,parse,run,action,resource,log}) as RequestHandler);
 };
 mount("get","/jobs/:jobId",req=>({...checked(job,req.params),...checked(empty,req.query)}),(c,co,i)=>readJobRequirements(c,co,i.jobId));
 mount("get","/jobs/:jobId/staff/:staffId/preview",req=>({...checked(z.object({jobId:uuid,staffId:uuid}).strict(),req.params),...checked(empty,req.query)}),(c,co,i)=>readJobStaffCompetencyPreview(c,co,i.jobId,i.staffId));
 mount("put","/jobs/:jobId",req=>({...checked(job,req.params),...checked(requirement,req.body)}),(c,co,i)=>setJobRequirement(c,co,i.jobId,i),"business.job.competency_requirement",data=>data.jobId);
 mount("get","/staff/:staffId",req=>({...checked(staff,req.params),...checked(z.object({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,5})$/).transform(Number).refine(n=>n<=100000&&n%100===0).optional()}).strict(),req.query)}),(c,co,i)=>readStaffCredentials(c,co,i.staffId,i.offset??0));
 mount("post","/staff/:staffId",req=>({...checked(staff,req.params),...checked(issue,req.body),actor:req.user?.id}),(c,co,i)=>issueStaffCredential(c,co,i.staffId,i,i.actor),"business.credential.issue",data=>data.id);
 mount("post","/staff/:staffId/:credentialId/revoke",req=>({...checked(credential,req.params),...checked(empty,req.body??{}),actor:req.user?.id}),(c,co,i)=>revokeStaffCredential(c,co,i.staffId,i.credentialId,i.actor),"business.credential.revoke",data=>data.id);
}
