// No provider verification endpoint: saving a secret is not a model call.
import type { Express, RequestHandler, Response } from "express";
import type { AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope.ts";
import { apiRateLimiter } from "../../middleware/rateLimiter.ts";
import { createCompanyByokKeyStore, parseByokChange, ByokError } from "../../workforce/runtime/company-byok-key.ts";
import type { TenantPool } from "../../infrastructure/database/tenant-context.ts";
import type { EnvLike } from "../../modules/chatbot/secrets/secret-box.ts";

export const COMPANY_BYOK_KEY_PATH = "/api/workforce/company-byok-key";
function refuse(error: unknown, res: Response) {
  if (error instanceof CompanyScopeError) return res.status(403).json({error:"owner_required"});
  if (error instanceof ByokError) {
    const status = {owner_required:403,conflict:409,invalid_request:400,entitlement_required:422,budget_required:422,key_required:422}[error.code];
    return res.status(status).json({error:error.code});
  }
  // No submitted key, database details, or encryption errors in responses.
  return res.status(503).json({error:"provider_key_unavailable"});
}

export function registerCompanyByokKeyRoutes(app:Express,deps:{pool:TenantPool;authenticate:RequestHandler;env?:EnvLike}) {
  const store=createCompanyByokKeyStore(deps.pool,deps.env??process.env);
  const handle=(write:boolean):RequestHandler=>async(req:AuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","no-store");
    const actor=req.userId;
    if(typeof actor!=="string"||!actor||req.user?.id!==actor) {
      res.status(401).json({error:"authentication_required"});return;
    }
    try {
      const companyId=getCompanyScope(req);
      if(Object.keys(req.query).length) {res.status(400).json({error:"invalid_request"});return;}
      if(!write) {
        if(req.body!==undefined&&(req.body===null||Object.getPrototypeOf(req.body)!==Object.prototype||Object.keys(req.body).length)){
          res.status(400).json({error:"invalid_request"});return;
        }
        res.json({companyId,actorId:actor,status:await store.read(companyId,actor)});return;
      }
      const change=parseByokChange(req.body);
      if(!change){res.status(400).json({error:"invalid_request"});return;}
      // The request key is used solely to seal it into the owner-authorized vault.
      res.json({companyId,actorId:actor,status:await store.change(companyId,actor,change)});
    }catch(error){refuse(error,res);}
  };
  app.get(COMPANY_BYOK_KEY_PATH,deps.authenticate,apiRateLimiter,handle(false));
  app.put(COMPANY_BYOK_KEY_PATH,deps.authenticate,apiRateLimiter,handle(true));
}
