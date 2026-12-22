import type {Express,RequestHandler,Response} from "express";
import type {Pool} from "pg";
import {z} from "zod";
import type {AuthRequest} from "../../middleware/auth";
import {getCompanyScope,CompanyScopeError} from "../../middleware/company-scope";
import {withTenant} from "../../infrastructure/database/tenant-context";
import {readFieldDay} from "../../modules/business/field-day/day-store.mjs";
const query=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),timezone:z.string().min(1).max(80)}).strict();
export function registerFieldDayRoutes(app:Express,deps:{pool:Pool;authenticate:RequestHandler}):void{
 if(process.env.FIELD_DAY_ENABLED!=="true")return;
 app.get("/api/desk/business/my-day",(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},deps.authenticate,async(req:AuthRequest,res:Response)=>{
  const actor=req.userId;if(typeof actor!=="string"||!actor||req.user?.id!==actor){res.status(401).json({error:"Authentication required"});return;}
  const parsed=query.safeParse(req.query);if(!parsed.success){res.status(400).json({error:"Invalid field day request"});return;}
  try{
   const co=getCompanyScope(req);
   const data=await withTenant(deps.pool,co,async c=>{
    const role=(await c.query<{role:unknown}>("SELECT public.business_actor_role($1,$2) AS role",[co,actor])).rows[0]?.role;
    if(role!=="owner"&&role!=="admin"&&role!=="member")return null;
    return readFieldDay(c,co,actor,parsed.data.date,parsed.data.timezone);
   },{appRole:"desk_app"});
   if(!data){res.status(403).json({error:"Current company membership required"});return;}res.json({data});
  }catch(e){if(e instanceof CompanyScopeError){res.status(403).json({error:"Company scope required"});return;}if(e instanceof TypeError||e instanceof RangeError){res.status(400).json({error:"Invalid or unsupported calendar day"});return;}res.status(500).json({error:"Field day unavailable"});}
 });
}
