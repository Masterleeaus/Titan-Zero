import type {Express,Request,RequestHandler} from "express";
import {z} from "zod";
import {pool} from "../../db";
import {authenticateToken} from "../../middleware/auth";
import {withTenant,type TenantQueryClient} from "../../infrastructure/database/tenant-context";
import {businessHandler,BusinessHttpError} from "../../modules/business/business-http.mjs";
import {createNote} from "../../modules/business/field-capture/note-store.mjs";
import {recordReview,reviewHistory} from "../../modules/business/field-capture/review-store.mjs";
import {captureDetail,captureQueue} from "../../modules/business/field-capture/queue-store.mjs";
import {logger} from "../../utils/logger";
const uid=z.string().uuid(),job=z.object({jobId:uid}).strict(),capture=job.extend({id:uid}),empty=z.object({}).strict();
const offset=z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),page=z.object({offset}).strict(),queue=page.extend({mode:z.enum(["review","commitments","all"]).optional()});
const note=z.object({id:uid,source:z.enum(["manual_note","manual_transcript"]),originalText:z.string().min(1).max(6000),visitId:uid.nullable(),consentConfirmed:z.literal(true)}).strict();
const review=z.object({id:uid,expectedVersion:z.number().int().min(0).max(2147483646),action:z.enum(["snooze","dismiss","confirm","revise","resolve"]),reason:z.string().trim().min(1).max(2000),title:z.string().trim().min(1).max(500).nullable(),dueAt:z.string().datetime({offset:true}).nullable()}).strict();
function checked<T>(schema:z.ZodType<T>,input:unknown):T{const parsed=schema.safeParse(input);if(!parsed.success)throw new BusinessHttpError(400,"Invalid capture request");return parsed.data;}
export function registerFieldCaptureRoutes(app:Express){
 if(process.env.FIELD_CAPTURE_ENABLED!=="true")return;
 const transact=(co:string,work:(c:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,co,work);
 function mount<I>(method:"get"|"post",path:string,parse:(req:Request)=>I,run:(c:TenantQueryClient,co:string,i:I,a:string)=>Promise<unknown>){
  const handler=businessHandler({transact,parse,run,log:(error:unknown)=>logger.error("[Field capture] request failed",error)});
  app[method]("/api/desk/business/field-capture/jobs/:jobId"+path,(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handler as RequestHandler);
 }
 mount("get","",req=>({...checked(job,req.params),...checked(queue,req.query)}),(c,co,i)=>captureQueue(c,co,i.jobId,i.mode??"review",i.offset??0));
 mount("post","",req=>{checked(empty,req.query);return {parent:checked(job,req.params),body:checked(note,req.body)};},(c,co,i,a)=>createNote(c,co,i.parent.jobId,a,i.body));
 mount("get","/:id",req=>{checked(empty,req.query);return checked(capture,req.params);},(c,co,i)=>captureDetail(c,co,i.jobId,i.id));
 mount("get","/:id/history",req=>({...checked(capture,req.params),...checked(page,req.query)}),(c,co,i)=>reviewHistory(c,co,i.jobId,i.id,i.offset??0));
 mount("post","/:id/review",req=>{checked(empty,req.query);return {parent:checked(capture,req.params),body:checked(review,req.body)};},(c,co,i,a)=>recordReview(c,co,i.parent.jobId,i.parent.id,a,i.body));
}
