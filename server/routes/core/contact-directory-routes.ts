import type { Express, RequestHandler } from "express";
import { pool } from "../../db";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { getCompanyScope } from "../../middleware/company-scope";
import { withTenant } from "../../infrastructure/database/tenant-context";
import { logger } from "../../utils/logger";
import { customerAccess, CUSTOMER_MEMBERSHIP_SQL } from "./customer-access";
import { isContactCategory, mayReadContactCategory, type ContactCategory, type ContactDirectoryRow } from "@shared/contact-directory";

const PAGE_LIMIT = 50;
// Filter every source independently. Staff and legacy campaign tables use the
// existing main DB role; customer and lead reads use the restricted tenant role.
const SELECTS: Record<ContactCategory, string> = {
  customers: `SELECT id::text AS id,name,email,phone,NULL::text AS status,NULL::text AS "campaignName"
    FROM public.clients WHERE company_id=$1::uuid AND id::text > $2
      AND strpos(lower(concat_ws(' ',name,email,phone)),lower($4))>0 ORDER BY id::text LIMIT $3`,
  staff: `SELECT u.id,u.name,u.email,NULL::text AS phone,m.role::text AS status,NULL::text AS "campaignName"
    FROM public.user_company_memberships m JOIN public.users u ON u.id=m.user_id
    WHERE m.company_id=$1::uuid AND u.is_active IS TRUE AND u.is_deleted IS FALSE
      AND m.role IN ('owner','admin','member') AND u.id > $2
      AND strpos(lower(concat_ws(' ',u.name,u.email)),lower($4))>0 ORDER BY u.id LIMIT $3`,
  leads: `SELECT id::text AS id,name,email,phone,lifecycle_state AS status,NULL::text AS "campaignName"
    FROM public.intake_leads WHERE company_id=$1::uuid AND id::text > $2
      AND strpos(lower(concat_ws(' ',name,email,phone)),lower($4))>0 ORDER BY id::text LIMIT $3`,
  campaigns: `SELECT c.id,concat_ws(' ',c.first_name,c.last_name) AS name,c.email,c.phone,c.status,p.name AS "campaignName"
    FROM public.contacts c JOIN public.campaigns p ON p.id=c.campaign_id AND p.company_id=c.company_id
    WHERE c.company_id=$1::uuid AND p.deleted_at IS NULL AND c.id > $2
      AND strpos(lower(concat_ws(' ',c.first_name,c.last_name,c.email,c.phone,p.name)),lower($4))>0 ORDER BY c.id LIMIT $3`,
};

class DirectoryAccessDenied extends Error {}

async function scopedDirectoryRows(category: ContactCategory, companyId: string, actorId: string, cursor: string, search: string) {
  const args = [companyId,cursor,PAGE_LIMIT+1,search];
  if (category === "customers" || category === "leads") {
    return withTenant(pool,companyId,async client=>{
      // The shipped native function locks membership/user for the duration of this read.
      const role = (await client.query<{role:unknown}>("SELECT public.business_actor_role($1::uuid,$2::text) AS role",[companyId,actorId])).rows[0]?.role;
      if (!mayReadContactCategory(role,category)) throw new DirectoryAccessDenied();
      return client.query<ContactDirectoryRow>(SELECTS[category],args);
    });
  }
  // These legacy tables are deliberately not granted to desk_app. Bind the
  // current membership and SELECT to one main-role transaction; every query
  // projects only the allowlisted contact fields and independently scopes company.
  const client=await pool.connect();
  let discard=false;
  try {
    await client.query("BEGIN");
    const roles=(await client.query<{role:unknown}>(CUSTOMER_MEMBERSHIP_SQL+" FOR SHARE OF m,u",[actorId,companyId])).rows;
    if (roles.length!==1 || !mayReadContactCategory(roles[0].role,category)) throw new DirectoryAccessDenied();
    const result=await client.query<ContactDirectoryRow>(SELECTS[category],args);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard=true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export function registerContactDirectoryRoutes(app: Express): void {
  const accessError = (error: unknown) => logger.error("[Contacts] Membership verification failed", error);
  const member = customerAccess(pool,false,accessError);
  const manager = customerAccess(pool,true,accessError);
  const verifyCategory: RequestHandler = (req,res,next) => {
    if (!isContactCategory(req.params.category)) return res.status(400).json({error:"Invalid contact category"});
    return (req.params.category === "customers" ? member : manager)(req as AuthRequest,res,next);
  };
  app.get("/api/desk/contacts/:category", authenticateToken as RequestHandler, (_req,res,next)=>{
    res.setHeader("Cache-Control","private, no-store"); next();
  }, verifyCategory, async (req: AuthRequest,res) => {
    const category = req.params.category;
    const cursor = req.query.cursor ?? "";
    const search = req.query.search ?? "";
    if (!isContactCategory(category) || Object.keys(req.query).some(key => key !== "cursor" && key !== "search") ||
        typeof search !== "string" || search.length > 100 || Array.from(search).some(ch=>ch.charCodeAt(0)<=31||ch.charCodeAt(0)===127) ||
        typeof cursor !== "string" || cursor.length > 128 || (cursor && !/^[A-Za-z0-9_-]+$/.test(cursor))) {
      return res.status(400).json({error:"Invalid contact directory request"});
    }
    try {
      const companyId = getCompanyScope(req).toLowerCase();
      if (!req.userId) throw new DirectoryAccessDenied();
      const result = await scopedDirectoryRows(category,companyId,req.userId,cursor,search.trim());
      const rows = result.rows.slice(0,PAGE_LIMIT);
      return res.json({data:{companyId,actorId:req.userId,category,rows,
        nextCursor:result.rows.length>PAGE_LIMIT ? rows[rows.length-1].id : null}});
    } catch(error) {
      if (error instanceof DirectoryAccessDenied) return res.status(403).json({error:"Insufficient company permissions"});
      logger.error("[Contacts] Directory read failed",error);
      return res.status(500).json({error:"Could not load contacts"});
    }
  });
}
