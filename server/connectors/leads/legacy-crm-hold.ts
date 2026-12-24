/** #1358: the old CRM pipeline is retained as historical source, not an active lead authority. */
import type { Express, RequestHandler } from "express";

export const LEGACY_CRM_HELD_CODE = "LEGACY_CRM_RETIRED";
export function legacyCrmWritesHeld(): boolean { return true; }
export function isRetiredCrmPath(path: string): boolean { return /^(?:\/api)?\/crm(?:\/|$)/i.test(path); }

export function mountLegacyCrmHold(app: Express, authenticate: RequestHandler): void {
  // Prefix mount holds every method and descendant, including forgotten CRUD/export routes.
  // Native session auth (not legacy parent/team impersonation) remains required.
  app.use("/api/crm", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  }, (req, res, next) => {
    const context = req as typeof req & { isTeamMember?: unknown; teamMember?: unknown; adminTeamMember?: unknown };
    if (context.isTeamMember || context.teamMember || context.adminTeamMember) {
      return res.status(403).json({ error: "Native company membership required" });
    }
    next();
  }, authenticate, (_req, res) => {
    res.status(410).json({ error: "The old CRM is retired. Use the native Contacts and Lead Inbox.", code: LEGACY_CRM_HELD_CODE });
  });
}
