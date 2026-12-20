import type {Express,RequestHandler,Response} from 'express';
import type {Pool} from 'pg';
import {z} from 'zod';
import type {AuthRequest} from '../../middleware/auth';
import {getCompanyScope,CompanyScopeError} from '../../middleware/company-scope';
import {withTenant,type TenantQueryClient} from '../../infrastructure/database/tenant-context';
import {attendanceIdentity} from '../../modules/business/attendance/identity.mjs';
import {AttendanceError} from '../../modules/business/attendance/errors.mjs';
import {clockIn,clockOut} from '../../modules/business/attendance/clock.mjs';
import {correctClock,voidClock} from '../../modules/business/attendance/review.mjs';
import {readAttendance,readAttendanceEvents} from '../../modules/business/attendance/history.mjs';
import {attendanceExport} from '../../modules/business/attendance/export.mjs';
const instant=z.string().datetime({offset:true});
const range=z.object({from:instant,to:instant}).strict();
const id=z.string().uuid();
const staff=z.string().min(1).max(255);
const command=z.object({commandId:id}).strict();
const change=command.extend({sessionId:id,version:z.number().int().positive()}).strict();
const review=change.extend({reason:z.string().trim().min(1).max(1000)}).strict();
const correction=review.extend({clockInAt:instant,clockOutAt:instant}).strict();
const empty=z.object({}).strict();
function checked<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new AttendanceError(400,'Invalid attendance request');
 return parsed.data;
}
export function registerAttendanceRoutes(app:Express,deps:{pool:Pool;authenticate:RequestHandler}):void{
 if(process.env.STAFF_ATTENDANCE_ENABLED!=='true')return;
 const prefix='/api/desk/business/attendance';
 const mount=<T>(method:'get'|'post',path:string,manager:boolean,parse:(r:AuthRequest)=>T,run:(c:TenantQueryClient,i:Awaited<ReturnType<typeof attendanceIdentity>>,p:T)=>Promise<unknown>)=>{
  app[method](prefix+path,deps.authenticate,async(req:AuthRequest,res:Response)=>{
   res.setHeader('Cache-Control','no-store');
   const actor=req.userId;
   if(typeof actor!=='string'||!actor||req.user?.id!==actor){res.status(401).json({error:'Authentication required'});return;}
   try{
    const co=getCompanyScope(req),input=parse(req);
    const target=manager&&req.params.staffId!==undefined?checked(staff,req.params.staffId):actor;
    const data=await withTenant(deps.pool,co,async c=>{
     const identity=await attendanceIdentity(c,co,actor,target,manager);
     return run(c,identity,input);
    },{appRole:'desk_app'});
    res.json({data});
   }catch(error){
    if(error instanceof CompanyScopeError){res.status(403).json({error:'Company scope required'});return;}
    if(error instanceof AttendanceError){res.status(error.status).json({error:error.message});return;}
    if(error instanceof RangeError||error instanceof TypeError){res.status(400).json({error:'Invalid attendance request'});return;}
    const code=(error as {code?:string})?.code;
    if(code==='42501'){res.status(403).json({error:'Attendance denied'});return;}
    if(code&&['23505','23514','40001','40P01'].includes(code)){res.status(409).json({error:'Attendance changed; refresh and reconcile'});return;}
    res.status(503).json({error:'Attendance unavailable'});
   }
  });
 };
 const getRange=(r:AuthRequest)=>checked(range,r.query);
 const post=<T>(schema:z.ZodType<T>)=>(r:AuthRequest)=>{checked(empty,r.query);return checked(schema,r.body);};
 mount('get','/self',false,getRange,(c,i,p)=>readAttendance(c,i,p.from,p.to));
 mount('post','/self/clock-in',false,post(command),(c,i,p)=>clockIn(c,i,p.commandId));
 mount('post','/self/clock-out',false,post(change),(c,i,p)=>clockOut(c,i,p.commandId,p.sessionId,p.version));
 mount('get','/staff-directory',true,r=>checked(z.object({search:z.string().trim().max(100)}).strict(),r.query),async(c,i,p)=>{
  const rows=(await c.query('SELECT * FROM public.business_list_staff($1,$2,$3,$4,$5)',[i.companyId,i.actorId,p.search,100,0])).rows;
  return rows;
 });
 mount('get','/staff/:staffId',true,getRange,(c,i,p)=>readAttendance(c,i,p.from,p.to));
 mount('get','/staff/:staffId/events/:sessionId',true,r=>{checked(empty,r.query);return checked(id,r.params.sessionId);},(c,i,p)=>readAttendanceEvents(c,i,p));
 mount('post','/staff/:staffId/correct',true,post(correction),(c,i,p)=>correctClock(c,i,p.commandId,p.sessionId,p.version,p.clockInAt,p.clockOutAt,p.reason));
 mount('post','/staff/:staffId/void',true,post(review),(c,i,p)=>voidClock(c,i,p.commandId,p.sessionId,p.version,p.reason));
 mount('post','/staff/:staffId/export',true,post(range.extend({confirmed:z.literal(true)}).strict()),(c,i,p)=>attendanceExport(c,i,p.from,p.to,p.confirmed));
}

