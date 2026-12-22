// Customer view of one issued service invoice through its share link (#1115, #684).
// Unauthenticated by design: the 256-bit link secret is the credential. The link names its company,
// so the read runs in that company's own tenant transaction under row-level security.
// Every refused link answers the same 404; /api/public carries the shared per-IP rate limit.
import type { Express, Request, Response } from "express";
import { pool } from "../../db";
import { withTenant, isCompanyId, type TenantPool } from "../../infrastructure/database/tenant-context";
import { isShareToken, readSharedServiceInvoice } from "../../modules/business/service-invoice-share-store.mjs";
import { logger } from "../../utils/logger";

export const publicInvoiceViewPath = "/api/public/invoice-view/:companyId/:token";

export function registerPublicInvoiceRoutes(app: Express, options: { pool?: TenantPool } = {}): void {
  const tenantPool = options.pool ?? (pool as unknown as TenantPool);
  app.get(publicInvoiceViewPath, async (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" });
    const { companyId, token } = req.params;
    const unavailable = () => res.status(404).json({ error: "This invoice link is not available. Ask the business for a new link." });
    if (Object.keys(req.query).length > 0 || !isCompanyId(companyId) || !isShareToken(token)) return unavailable();
    try {
      const view = await withTenant(tenantPool, companyId, client => readSharedServiceInvoice(client, companyId, token));
      if (!view) return unavailable();
      return res.status(200).json({ data: view });
    } catch (error) {
      logger.error("[Public invoice view] read failed", { name: error instanceof Error ? error.name : "Error" });
      return res.status(503).json({ error: "The invoice can't be shown right now. Try again shortly." });
    }
  });
}
