import type { Express, Response } from "express";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope";
import { withTenant } from "../../infrastructure/database/tenant-context";
import { recordCustomerMutation } from "./customer-audit";
import { logger } from "../../utils/logger";
import { customerAccess } from "./customer-access";
import { CustomerTransactionAccessDenied, requireCustomerTransactionAccess, nativeDeskCustomerRequest } from "./customer-transaction-access.ts";
import { registerSiteHistoryRoutes } from "./site-history-routes";
import { readRebookingOpportunities } from "../../modules/business/rebooking-opportunity.mjs";

const clientInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).or(z.literal("")).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

const clientPatch = clientInput.partial().refine((value) => Object.keys(value).length > 0, {
  message: "At least one client field is required",
});

const propertyInput = z.object({
  name: z.string().trim().max(200).nullable().optional(),
  address: z.string().trim().min(1).max(500),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  zip: z.string().trim().max(30).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

const propertyPatch = propertyInput.partial().refine((value) => Object.keys(value).length > 0, {
  message: "At least one property field is required",
});

const uuidParam = z.string().uuid();

type ClientRow = {
  id: string;
  companyId: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type PropertyRow = {
  id: string;
  companyId: string;
  clientId: string;
  name: string | null;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function companyIdFor(req: AuthRequest, res: Response): string | null {
  try {
    return getCompanyScope(req);
  } catch (error) {
    if (error instanceof CompanyScopeError) {
      res.status(403).json({ error: "Company scope required" });
      return null;
    }
    throw error;
  }
}

function idParam(value: string, label: string, res: Response): string | null {
  const parsed = uuidParam.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({ error: `Invalid ${label}` });
    return null;
  }
  return parsed.data;
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23503";
}

const clientColumns: Record<keyof Pick<z.infer<typeof clientPatch>, "name" | "email" | "phone" | "notes">, string> = {
  name: "name",
  email: "email",
  phone: "phone",
  notes: "notes",
};

const propertyColumns: Record<keyof Pick<z.infer<typeof propertyPatch>, "name" | "address" | "city" | "state" | "zip" | "notes">, string> = {
  name: "name",
  address: "address",
  city: "city",
  state: "state",
  zip: "zip",
  notes: "notes",
};

function patchAssignments<T extends object>(data: T, columns: Record<keyof T, string>, values: unknown[]): string[] {
  const assignments: string[] = [];
  const record = data as Record<keyof T, unknown>;
  for (const key of Object.keys(columns) as Array<keyof T>) {
    const value = record[key];
    if (value !== undefined) {
      values.push(value === "" ? null : value);
      assignments.push(`${columns[key]} = $${values.length}`);
    }
  }
  assignments.push("updated_at = now()");
  return assignments;
}

export function registerClientRoutes(app: Express): void {
  app.use(nativeDeskCustomerRequest);
  registerSiteHistoryRoutes(app);
  const accessError = (error: unknown) => logger.error("[Desk Clients] Access verification failed:", error);
  const requireMember = customerAccess(pool, false, accessError);
  const requireManager = customerAccess(pool, true, accessError);
  // This is the canonical business customer directory, separate from /api/contacts.
  // Every query runs on the pinned connection after SET LOCAL ROLE desk_app and
  // transaction-local app.company_id have been set by withTenant().
  app.get("/api/desk/clients", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const term = typeof req.query.search === "string" ? req.query.search.trim() : "";
    if (term.length > 120) return res.status(400).json({ error: "Search term is too long" });
    try {
      const rows = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const values: unknown[] = [companyId];
        let search = "";
        if (term) {
          values.push(`%${term}%`);
          search = " AND (name ILIKE $2 OR COALESCE(email, '') ILIKE $2 OR COALESCE(phone, '') ILIKE $2)";
        }
        const result = await client.query<ClientRow>(
          `SELECT id, company_id AS "companyId", name, email, phone, notes,
                  created_at AS "createdAt", updated_at AS "updatedAt"
             FROM clients
            WHERE company_id = $1${search}
            ORDER BY updated_at DESC, id DESC
            LIMIT 100`,
          values,
        );
        return result.rows;
      });
      res.json({ data: rows });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to list clients:", error);
      res.status(500).json({ error: "Failed to list clients" });
    }
  });

  // Customer retention is a read-only manager workflow on the native CRM directory.
  app.get("/api/desk/clients/:clientId/rebooking-opportunities", authenticateToken, requireManager, async (req: AuthRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (process.env.CUSTOMER_LIFECYCLE_ENABLED !== "true") return res.status(404).json({ error: "Rebooking is not enabled" });
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    const query = z.object({ inactiveDays: z.string().regex(/^[1-9][0-9]{0,3}$/).transform(Number).refine(v => v <= 3650) }).strict().safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: "Choose a service interval of 1 to 3650 days" });
    try {
      const result = await withTenant(pool, companyId, async (db) => {
        const role = (await db.query<{ role: string }>("SELECT public.business_actor_role($1,$2) AS role", [companyId, req.userId])).rows[0]?.role;
        if (role !== "owner" && role !== "admin") return { denied: true as const };
        return { denied: false as const, data: await readRebookingOpportunities(db, companyId, clientId, query.data.inactiveDays) };
      });
      if (result.denied) return res.status(403).json({ error: "Business administrator required" });
      if (!result.data) return res.status(404).json({ error: "Client not found" });
      return res.json({ data: result.data });
    } catch (error) {
      logger.error("[Desk Clients] Rebooking assessment failed", { name: error instanceof Error ? error.name : "Error" });
      return res.status(503).json({ error: "Rebooking assessment unavailable" });
    }
  });

  app.post("/api/desk/clients", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const parsed = clientInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid client", details: parsed.error.issues });
    try {
      const created = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const result = await client.query<ClientRow>(
          `INSERT INTO clients (company_id, name, email, phone, notes)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, company_id AS "companyId", name, email, phone, notes,
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
          [companyId, parsed.data.name, parsed.data.email || null, parsed.data.phone || null, parsed.data.notes || null],
        );
        return recordCustomerMutation(client, req.userId, companyId, "client.create", result.rows[0]);
      });

      res.status(201).json({ data: created });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to create client:", error);
      res.status(500).json({ error: "Failed to create client" });
    }
  });

  app.get("/api/desk/clients/:clientId", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    try {
      const data = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const found = await client.query<ClientRow>(
          `SELECT id, company_id AS "companyId", name, email, phone, notes,
                  created_at AS "createdAt", updated_at AS "updatedAt"
             FROM clients WHERE id = $1 AND company_id = $2 LIMIT 1`,
          [clientId, companyId],
        );
        if (!found.rows[0]) return null;
        const properties = await client.query<PropertyRow>(
          `SELECT id, company_id AS "companyId", client_id AS "clientId", name, address,
                  city, state, zip, notes, created_at AS "createdAt", updated_at AS "updatedAt"
             FROM properties WHERE client_id = $1 AND company_id = $2
             ORDER BY updated_at DESC, id DESC`,
          [clientId, companyId],
        );
        return { ...found.rows[0], properties: properties.rows, ...(process.env.CUSTOMER_LIFECYCLE_ENABLED === "true" ? { rebookingEnabled: true } : {}) };
      });
      if (!data) return res.status(404).json({ error: "Client not found" });
      res.json({ data });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to fetch client:", error);
      res.status(500).json({ error: "Failed to fetch client" });
    }
  });

  app.patch("/api/desk/clients/:clientId", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    const parsed = clientPatch.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid client update", details: parsed.error.issues });
    try {
      const updated = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const values: unknown[] = [clientId, companyId];
        const assignments = patchAssignments(parsed.data, clientColumns, values);
        const result = await client.query<ClientRow>(
          `UPDATE clients SET ${assignments.join(", ")}
            WHERE id = $1 AND company_id = $2
            RETURNING id, company_id AS "companyId", name, email, phone, notes,
                      created_at AS "createdAt", updated_at AS "updatedAt"`,
          values,
        );
        return recordCustomerMutation(client, req.userId, companyId, "client.update", result.rows[0]);
      });
      if (!updated) return res.status(404).json({ error: "Client not found" });

      res.json({ data: updated });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to update client:", error);
      res.status(500).json({ error: "Failed to update client" });
    }
  });

  app.delete("/api/desk/clients/:clientId", authenticateToken, requireManager, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    try {
      const deleted = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, true);
        const result = await client.query<{ id: string }>(
          "DELETE FROM clients WHERE id = $1 AND company_id = $2 RETURNING id",
          [clientId, companyId],
        );
        return recordCustomerMutation(client, req.userId, companyId, "client.delete", result.rows[0]);
      });
      if (!deleted) return res.status(404).json({ error: "Client not found" });

      res.json({ success: true });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      if (isForeignKeyViolation(error)) return res.status(409).json({ error: "Client is in use and cannot be deleted" });
      logger.error("[Desk Clients] Failed to delete client:", error);
      res.status(500).json({ error: "Failed to delete client" });
    }
  });

  app.get("/api/desk/clients/:clientId/properties", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    try {
      const rows = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const parent = await client.query<{ id: string }>(
          "SELECT id FROM clients WHERE id = $1 AND company_id = $2 LIMIT 1",
          [clientId, companyId],
        );
        if (!parent.rows[0]) return null;
        const properties = await client.query<PropertyRow>(
          `SELECT id, company_id AS "companyId", client_id AS "clientId", name, address,
                  city, state, zip, notes, created_at AS "createdAt", updated_at AS "updatedAt"
             FROM properties WHERE client_id = $1 AND company_id = $2
             ORDER BY updated_at DESC, id DESC`,
          [clientId, companyId],
        );
        return properties.rows;
      });
      if (!rows) return res.status(404).json({ error: "Client not found" });
      res.json({ data: rows });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to list properties:", error);
      res.status(500).json({ error: "Failed to list properties" });
    }
  });

  app.post("/api/desk/clients/:clientId/properties", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    const parsed = propertyInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid property", details: parsed.error.issues });
    try {
      const created = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const parent = await client.query<{ id: string }>(
          "SELECT id FROM clients WHERE id = $1 AND company_id = $2 LIMIT 1",
          [clientId, companyId],
        );
        if (!parent.rows[0]) return null;
        const result = await client.query<PropertyRow>(
          `INSERT INTO properties (company_id, client_id, name, address, city, state, zip, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, company_id AS "companyId", client_id AS "clientId", name, address,
                     city, state, zip, notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
          [companyId, parent.rows[0].id, parsed.data.name || null, parsed.data.address,
           parsed.data.city || null, parsed.data.state || null, parsed.data.zip || null, parsed.data.notes || null],
        );
        return recordCustomerMutation(client, req.userId, companyId, "property.create", result.rows[0]);
      });
      if (!created) return res.status(404).json({ error: "Client not found" });

      res.status(201).json({ data: created });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to create property:", error);
      res.status(500).json({ error: "Failed to create property" });
    }
  });

  app.patch("/api/desk/clients/:clientId/properties/:propertyId", authenticateToken, requireMember, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    const propertyId = idParam(req.params.propertyId, "property id", res);
    if (!propertyId) return;
    const parsed = propertyPatch.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid property update", details: parsed.error.issues });
    try {
      const updated = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, false);
        const values: unknown[] = [propertyId, clientId, companyId];
        const assignments = patchAssignments(parsed.data, propertyColumns, values);
        const result = await client.query<PropertyRow>(
          `UPDATE properties SET ${assignments.join(", ")}
            WHERE id = $1 AND client_id = $2 AND company_id = $3
            RETURNING id, company_id AS "companyId", client_id AS "clientId", name, address,
                      city, state, zip, notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
          values,
        );
        return recordCustomerMutation(client, req.userId, companyId, "property.update", result.rows[0]);
      });
      if (!updated) return res.status(404).json({ error: "Property not found" });

      res.json({ data: updated });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      logger.error("[Desk Clients] Failed to update property:", error);
      res.status(500).json({ error: "Failed to update property" });
    }
  });

  app.delete("/api/desk/clients/:clientId/properties/:propertyId", authenticateToken, requireManager, async (req: AuthRequest, res: Response) => {
    const companyId = companyIdFor(req, res);
    if (!companyId) return;
    const clientId = idParam(req.params.clientId, "client id", res);
    if (!clientId) return;
    const propertyId = idParam(req.params.propertyId, "property id", res);
    if (!propertyId) return;
    try {
      const deleted = await withTenant(pool, companyId, async (client) => {
        await requireCustomerTransactionAccess(client, companyId, req.userId, true);
        const result = await client.query<{ id: string }>(
          "DELETE FROM properties WHERE id = $1 AND client_id = $2 AND company_id = $3 RETURNING id",
          [propertyId, clientId, companyId],
        );
        return recordCustomerMutation(client, req.userId, companyId, "property.delete", result.rows[0]);
      });
      if (!deleted) return res.status(404).json({ error: "Property not found" });

      res.json({ success: true });
    } catch (error) {
      if (error instanceof CustomerTransactionAccessDenied) return res.status(403).json({ error: "Insufficient company permissions" });
      if (isForeignKeyViolation(error)) return res.status(409).json({ error: "Property is in use and cannot be deleted" });
      logger.error("[Desk Clients] Failed to delete property:", error);
      res.status(500).json({ error: "Failed to delete property" });
    }
  });
}
