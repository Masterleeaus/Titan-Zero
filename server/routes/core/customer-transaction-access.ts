/** Native customer CRUD: verify the current actor on the same restricted transaction as the record work. */
import type { RequestHandler } from "express";
import type { TenantQueryClient } from "../../infrastructure/database/tenant-context.ts";

export class CustomerTransactionAccessDenied extends Error {
  constructor() { super("Insufficient company permissions"); }
}

// Called only after withTenant has pinned the company. Migration 0050's SECURITY
// DEFINER checks that scope and takes FOR SHARE on the live membership and user.
export async function requireCustomerTransactionAccess(
  client: Pick<TenantQueryClient, "query">, companyId: string, actorId: string | undefined, manager: boolean,
): Promise<void> {
  if (typeof actorId !== "string" || !actorId || actorId.length > 255) throw new CustomerTransactionAccessDenied();
  const { rows } = await client.query<{ role: unknown }>(
    "SELECT public.business_actor_role($1,$2) AS role", [companyId, actorId],
  );
  const role = rows.length === 1 ? rows[0].role : null;
  if (role !== "owner" && role !== "admin" && (manager || role !== "member")) {
    throw new CustomerTransactionAccessDenied();
  }
}

/** Exact nine existing route declarations; GET also covers Express automatic HEAD. */
export function isNativeDeskCustomerPath(method: string, path: string): boolean {
  const base = /^(?:\/api)?\/desk\/clients\/?$/i;
  const client = /^(?:\/api)?\/desk\/clients\/[^/]+\/?$/i;
  const properties = /^(?:\/api)?\/desk\/clients\/[^/]+\/properties\/?$/i;
  const property = /^(?:\/api)?\/desk\/clients\/[^/]+\/properties\/[^/]+\/?$/i;
  if (method === "GET" || method === "HEAD") return base.test(path) || client.test(path) || properties.test(path);
  if (method === "POST") return base.test(path) || properties.test(path);
  if (method === "PATCH" || method === "DELETE") return client.test(path) || property.test(path);
  return false;
}

/** Only the exact native directory routes bypass optional parent/team impersonation. */
export const nativeDeskCustomerRequest: RequestHandler = (req, res, next) => {
  if (!isNativeDeskCustomerPath(req.method, req.path)) return next();
  res.setHeader("Cache-Control", "no-store");
  const context = req as typeof req & { isTeamMember?: unknown; teamMember?: unknown; adminTeamMember?: unknown };
  if (context.isTeamMember || context.teamMember || context.adminTeamMember) {
    return res.status(403).json({ error: "Native company membership required" });
  }
  next();
};
