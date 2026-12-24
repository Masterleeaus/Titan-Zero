import type { RequestHandler, Router } from "express";

// #614/#252: the old user-wide dashboard is not a native company-scoped read.
export function isRetiredDashboardPath(path: string): boolean {
  return /^(?:\/api)?\/dashboard\/?$/i.test(path);
}

export function mountLegacyDashboardHold(router: Router, authenticate: RequestHandler): void {
  router.all("/api/dashboard", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  }, (req, res, next) => {
    const context = req as typeof req & { isTeamMember?: unknown; teamMember?: unknown; adminTeamMember?: unknown };
    if (context.isTeamMember || context.teamMember || context.adminTeamMember) {
      return res.status(403).json({ error: "Native company membership required" });
    }
    next();
  }, authenticate, (_req, res) => {
    res.status(410).json({ error: "Use the native company dashboard.", code: "LEGACY_DASHBOARD_RETIRED" });
  });
}
