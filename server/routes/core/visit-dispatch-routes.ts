import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken } from "../../middleware/auth";
import { withTenant, type TenantQueryClient } from "../../infrastructure/database/tenant-context";
import { businessHandler, BusinessHttpError } from "../../modules/business/business-http.mjs";
import { readVisitDispatchPreview } from "../../modules/business/visit-dispatch-preview.mjs";
import { logger } from "../../utils/logger";

const params = z.object({jobId:z.string().uuid(),visitId:z.string().uuid()}).strict();
const query = z.object({
  search:z.string().trim().max(100).optional(),
  limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),
  offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),
}).strict();
type Input = z.infer<typeof params> & z.infer<typeof query>;

export function registerVisitDispatchRoutes(app: Express): void {
  const handler = businessHandler({
    transact:(companyId:string, work:(client:TenantQueryClient)=>Promise<unknown>)=>withTenant(pool,companyId,work),
    parse:(req:{params:unknown;query:unknown})=>{
      const p=params.safeParse(req.params), q=query.safeParse(req.query);
      if(!p.success||!q.success)throw new BusinessHttpError(400,"Invalid dispatch preview request");
      return {...p.data,...q.data};
    },
    run:(client:TenantQueryClient,companyId:string,input:Input,actor:string)=>readVisitDispatchPreview(client,companyId,actor,input),
    log:(error:unknown)=>logger.error("[Dispatch preview] request failed",error),
  });
  app.get("/api/desk/business/jobs/:jobId/visits/:visitId/dispatch-preview",
    (_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},
    authenticateToken as RequestHandler,handler as RequestHandler);
}
