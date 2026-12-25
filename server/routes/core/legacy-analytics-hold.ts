/** Retired user-wide call analytics; the native workspace uses verified company reports only. */
import type { Router, RequestHandler } from "express";

export const LEGACY_ANALYTICS_HELD_CODE = "LEGACY_ANALYTICS_RETIRED";
// Exactly these two historical endpoints, including HEAD/other methods and the optional /api mount prefix.
export function isRetiredAnalyticsPath(path: string): boolean {
  return /^(?:\/api)?\/analytics(?:\/export-pdf)?\/?$/i.test(path);
}

export function mountLegacyAnalyticsHold(router: Router, authenticate: RequestHandler): void {
  router.all(["/api/analytics", "/api/analytics/export-pdf"], (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const context = req as typeof req & { isTeamMember?: unknown; teamMember?: unknown; adminTeamMember?: unknown };
    if (context.isTeamMember || context.teamMember || context.adminTeamMember) {
      return res.status(403).json({ error: "Native company membership required" });
    }
    next();
  }, authenticate, (_req, res) => {
    res.status(410).json({ error: "The old call analytics and PDF export are retired. Use native business reports where available.", code: LEGACY_ANALYTICS_HELD_CODE });
  });
}
