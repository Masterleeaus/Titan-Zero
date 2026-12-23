// #477: current native owner/admin controls for the connection's booking permission only.
import type { Express, Request, RequestHandler, Response } from "express";
import type { AuthRequest } from "../../middleware/auth";
import { getCompanyScope } from "../../middleware/company-scope.ts";
import { apiRateLimiter } from "../../middleware/rateLimiter.ts";
import { createBookingSiteGrantStore, readBookingGrantInput } from "../../infrastructure/front-desk/booking-grant-store.ts";
import { withTenant, type TenantPool } from "../../infrastructure/database/tenant-context.ts";

export const FRONT_DESK_BOOKING_GRANT_PATH="/api/front-desk/connections/:id/booking-grant";
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Dependencies = {pool:TenantPool;authenticate:RequestHandler;companyScope:RequestHandler;requireAdmin:RequestHandler};
export function registerBookingSiteGrantRoutes(app:Express,deps:Dependencies) {
  const grants=createBookingSiteGrantStore((company,work)=>withTenant(deps.pool,company,work));
  const chain=[deps.authenticate,deps.companyScope,deps.requireAdmin,apiRateLimiter];
  const handle=(write:boolean):RequestHandler=>async(req:Request,res:Response)=>{
    res.setHeader("Cache-Control","no-store");
    try{
      if(!ID.test(req.params.id)){res.status(404).json({error:"not_found"});return;}
      if(Object.keys(req.query).length){res.status(400).json({error:"invalid_grant"});return;}
      const auth=req as AuthRequest, actor=auth.userId;
      if(typeof actor!=="string"||!actor||auth.user?.id!==actor){res.status(403).json({error:"forbidden"});return;}
      const company=getCompanyScope(req);
      if(!write){
        const grant=await grants.get(company,req.params.id,actor);
        if(!grant){res.status(404).json({error:"not_found"});return;}
        res.json({grant});return;
      }
      const change=readBookingGrantInput(req.body);
      if(!change){res.status(400).json({error:"invalid_grant"});return;}
      const grant=await grants.set(company,req.params.id,actor,change);
      if(!grant){res.status(503).json({error:"unavailable"});return;}
      res.json({grant});
    }catch(error){
      const code=(error as {code?:unknown}|null)?.code;
      if(code==="40001"){res.status(409).json({error:"grant_changed"});return;}
      res.status(code==="42501"?403:503).json({error:code==="42501"?"forbidden":"unavailable"});
    }
  };
  app.get(FRONT_DESK_BOOKING_GRANT_PATH,...chain,handle(false));
  app.put(FRONT_DESK_BOOKING_GRANT_PATH,...chain,handle(true));
}
