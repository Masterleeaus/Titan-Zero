import type {Express,Request,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {listIssues,createIssue,reviewIssue} from "../../modules/business/site-history/issue-store.mjs";
import {listObservations,addObservation} from "../../modules/business/site-history/observation-store.mjs";
import {readConditions} from "../../modules/business/site-history/condition-trends.mjs";
import {readServiceHistory} from "../../modules/business/site-history/service-history.mjs";
import {readTimeline} from "../../modules/business/site-history/timeline-store.mjs";
import {readRecurringReview} from "../../modules/business/site-history/recurrence-review.mjs";
import {logger} from "../../utils/logger";
const uid=z.string().uuid(),text=(max:number)=>z.string().trim().min(1).max(max);
const parent=z.object({propertyId:uid}).strict(),issue=z.object({propertyId:uid,id:uid}).strict();
const page=z.object({offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional()}).strict();
const status=z.enum(["open","monitoring","resolved","referred"]),severity=z.enum(["minor","moderate","major","critical"]);
const issueQuery=page.extend({status:z.enum(["active","all","open","monitoring","resolved","referred"]).optional()});
const create=z.object({id:uid,eventId:uid,area:text(200),itemKey:text(200),title:text(500),description:text(4000),severity}).strict();
const review=z.object({eventId:uid,status,severity,reason:text(2000),revision:text(40)}).strict();
const observationQuery=page.extend({kind:z.enum(["note","condition"])});
const observation=z.discriminatedUnion("kind",[z.object({id:uid,kind:z.literal("note"),body:text(4000),pinned:z.boolean(),visitId:uid.nullable().optional()}).strict(),z.object({id:uid,kind:z.literal("condition"),area:text(200),condition:z.enum(["good","fair","poor","critical","not_assessed"]),body:text(4000),pinned:z.literal(false),visitId:uid.nullable().optional()}).strict()]);
function checked<T>(schema:z.ZodType<T>,v:unknown):T{const r=schema.safeParse(v);if(!r.success)throw new BusinessHttpError(400,"Invalid site history request");return r.data;}
export function registerSiteHistoryRoutes(app:Express){
 if(process.env.SITE_HISTORY_ENABLED!=="true")return;
 const transact=(co:string,work:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,co,work);
 function mount<I>(method:"get"|"post"|"patch",path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,i:I,a:string)=>Promise<unknown>){
  const handler=businessHandler({transact,parse,run,log:(error:unknown)=>logger.error("[Site history] request failed",error)});
  app[method]("/api/desk/business/site-history/:propertyId"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("get","/issues",req=>({...checked(parent,req.params),...checked(issueQuery,req.query)}),(c,co,i)=>listIssues(c,co,i.propertyId,i));
 mount("post","/issues",req=>({...checked(parent,req.params),...checked(create,req.body)}),(c,co,i,a)=>createIssue(c,co,i.propertyId,a,i));
 mount("patch","/issues/:id",req=>({...checked(issue,req.params),...checked(review,req.body)}),(c,co,i,a)=>reviewIssue(c,co,i.propertyId,a,i));
 mount("get","/observations",req=>({...checked(parent,req.params),...checked(observationQuery,req.query)}),(c,co,i)=>listObservations(c,co,i.propertyId,i));
 mount("post","/observations",req=>({...checked(parent,req.params),...checked(observation,req.body)}),(c,co,i,a)=>addObservation(c,co,i.propertyId,a,i));
 mount("get","/conditions",req=>({...checked(parent,req.params),...checked(page,req.query)}),(c,co,i)=>readConditions(c,co,i.propertyId,i));
 mount("get","/services",req=>({...checked(parent,req.params),...checked(page,req.query)}),(c,co,i)=>readServiceHistory(c,co,i.propertyId,i));
 mount("get","/timeline",req=>({...checked(parent,req.params),...checked(page,req.query)}),(c,co,i)=>readTimeline(c,co,i.propertyId,i));
 mount("get","/recurring",req=>({...checked(parent,req.params),...checked(page,req.query)}),(c,co,i)=>readRecurringReview(c,co,i.propertyId,i));
}
