import type { Express, Response, RequestHandler } from "express";
import { storage, LegacyContactsAccessDenied, assertLegacyContactsManager } from "../../storage";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope";
import { logger } from "../../utils/logger";

// Reject legacy contexts even if another middleware populated a parent user.
// The optional team adapter also bypasses the entire native Contacts family.
const nativeActorOnly: RequestHandler = (req,res,next)=>{
  const context=req as typeof req & {isTeamMember?:unknown;teamMember?:unknown;adminTeamMember?:unknown};
  if(context.isTeamMember || context.teamMember || context.adminTeamMember)
    return res.status(403).json({error:"Native company membership required"});
  return next();
};
const noStore: RequestHandler=(_req,res,next)=>{res.setHeader("Cache-Control","private, no-store");next();};
function scopeFor(req:AuthRequest) {
  if(typeof req.userId!=="string"||req.user?.id!==req.userId)throw new LegacyContactsAccessDenied();
  return {actorId:req.userId,companyId:getCompanyScope(req)};
}
function readFailure(error:unknown,res:Response) {
  if(error instanceof LegacyContactsAccessDenied||error instanceof CompanyScopeError)return res.status(403).json({error:"Insufficient company permissions"});
  logger.error("Read legacy contacts failed",error);
  return res.status(500).json({error:"Failed to get contacts"});
}

export function registerContactsToolsRoutes(app: Express): void {
  // Compatibility reads preserve the old user-owned projection, additionally
  // bound to the verified current company, native owner/admin and live account.
  app.get("/api/contacts", nativeActorOnly, authenticateToken, noStore, async (req: AuthRequest, res: Response) => {
    try {
      const scope=scopeFor(req);
      const allContacts = await storage.getUserContacts(scope.actorId,scope.companyId);
      const requestsPagination = req.query.page !== undefined || req.query.pageSize !== undefined;
      if (requestsPagination) {
        const page = Number(req.query.page ?? 1),pageSize=Number(req.query.pageSize ?? 25);
        if(!Number.isSafeInteger(page)||page<1||page>1000000||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)
          return res.status(400).json({error:"Invalid pagination"});
        const offset = (page - 1) * pageSize;
        const totalItems = allContacts.length;
        return res.json({data:allContacts.slice(offset,offset+pageSize),pagination:{page,pageSize,totalItems,totalPages:Math.ceil(totalItems/pageSize)}});
      }
      return res.json(allContacts);
    } catch (error: unknown) {return readFailure(error,res);}
  });
  app.get("/api/contacts/deduplicated", nativeActorOnly, authenticateToken, noStore, async (req: AuthRequest, res: Response) => {
    try {
      const scope=scopeFor(req);
      return res.json(await storage.getUserContactsDeduplicated(scope.actorId,scope.companyId));
    } catch (error:unknown) {return readFailure(error,res);}
  });
  // A deduplicated row may represent multiple real contacts or a synthetic
  // call/lead identity. It is not an authoritative mutation target.
  app.delete("/api/contacts/:id", nativeActorOnly, authenticateToken, noStore, async(req:AuthRequest,res)=>{
    try{const scope=scopeFor(req);await assertLegacyContactsManager(scope.actorId,scope.companyId);
      return res.status(410).json({error:"Legacy contact deletion is disabled. No contact was deleted."});
    }catch(error){return readFailure(error,res);}
  });

  // Tools remain on their existing independent authority and behavior.
  app.get("/api/tools", authenticateToken, async (req: AuthRequest, res: Response) => {
    try {
      const tools = await storage.getUserTools(req.userId!);
      res.json(tools);
    } catch (error: unknown) {
      logger.error("Get tools error:", error);
      res.status(500).json({ error: "Failed to get tools" });
    }
  });
}
