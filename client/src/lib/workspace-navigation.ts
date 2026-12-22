// Presentation registry for mounted native workspace features.
// The API and each page retain their existing authorization checks.
export type WorkspaceRole = "owner" | "admin" | "member" | null;
type IconKey = "home" | "customers" | "calendar" | "quote" | "job" | "invoice" | "service" | "team" | "automation" | "intelligence" | "offline";
type Access = "all" | "membership" | "manager";
type Feature = { id: string; href: string; labelKey: string; label: string; icon: IconKey; access: Access; shortcut?: boolean; offline?: boolean; attendance?: boolean; assets?: boolean };
export const WORKSPACE_FEATURES: readonly Feature[] = [
  { id: "home", href: "/app", labelKey: "nav.home", label: "Home", icon: "home", access: "all" },
  { id: "customers", href: "/app/customers", labelKey: "nav.customers", label: "Customers", icon: "customers", access: "membership", shortcut: true },
  { id: "bookings", href: "/app/bookings", labelKey: "nav.businessBookings", label: "Bookings", icon: "calendar", access: "manager", shortcut: true },
  { id: "quotes", href: "/app/quotes", labelKey: "nav.businessQuotes", label: "Quotes", icon: "quote", access: "manager", shortcut: true },
  { id: "jobs", href: "/app/jobs", labelKey: "nav.businessJobs", label: "Jobs", icon: "job", access: "manager", shortcut: true },
  { id: "invoices", href: "/app/invoices", labelKey: "nav.businessInvoices", label: "Invoices", icon: "invoice", access: "manager", shortcut: true },
  { id: "services", href: "/app/services", labelKey: "nav.businessServices", label: "Services", icon: "service", access: "manager", shortcut: true },
  { id: "my-visits", href: "/app/my-visits", labelKey: "nav.myVisits", label: "My visits", icon: "calendar", access: "membership", shortcut: true },
  { id: "attendance", href: "/app/attendance", labelKey: "nav.attendance", label: "Staff attendance", icon: "team", access: "membership", attendance: true },
  { id: "assets", href: "/app/assets", labelKey: "nav.assets", label: "Assets", icon: "service", access: "manager", assets: true },
  { id: "offline-visits", href: "/app/offline-visits", labelKey: "nav.offlineVisits", label: "Offline field operations", icon: "offline", access: "membership", offline: true },
  { id: "intelligence", href: "/app/intelligence", labelKey: "nav.intelligence", label: "Intelligence", icon: "intelligence", access: "membership", shortcut: true },
  { id: "smart-tasks", href: "/app/settings?tab=smart-tasks", labelKey: "nav.smartTasks", label: "Smart Tasks", icon: "automation", access: "manager", shortcut: true },
  { id: "team", href: "/app/settings?tab=team", labelKey: "team.tab", label: "Team", icon: "team", access: "manager", shortcut: true },
  { id: "workforce", href: "/app/workforce/roster", labelKey: "nav.workforceRoster", label: "AI Workforce", icon: "team", access: "manager" },
];
export function workspaceRole(value: unknown): WorkspaceRole {
  return value === "owner" || value === "admin" || value === "member" ? value : null;
}
export function workspaceFeatures(role: WorkspaceRole, offlineEnabled: boolean, procurementEnabled = false): Feature[] {
  const verified = workspaceRole(role);
  const manager = verified === "owner" || verified === "admin";
  const features: readonly Feature[] = procurementEnabled ? [...WORKSPACE_FEATURES, { id: "procurement", href: "/app/procurement", labelKey: "nav.procurement", label: "Materials & procurement", icon: "service", access: "manager" }] : WORKSPACE_FEATURES;
  return features.filter(feature =>
    (!feature.offline || offlineEnabled) &&
    (!feature.attendance || import.meta.env?.VITE_STAFF_ATTENDANCE_ENABLED==="true") &&
    (!feature.assets || import.meta.env?.VITE_BUSINESS_ASSETS_ENABLED==="true") &&
    (feature.access === "all" || (feature.access === "membership" && verified !== null) || (feature.access === "manager" && manager))
  );
}
export function workspaceFeatureActive(href: string, pathname: string, search: string): boolean {
  const [path, query] = href.split("?");
  if (path === "/app") return pathname === "/app" || pathname === "/app/dashboard";
  if (path === "/app/workforce/roster") return pathname.startsWith("/app/workforce/");
  if (path !== pathname) return false;
  const tab = new URLSearchParams(query).get("tab");
  return !tab || new URLSearchParams(search).get("tab") === tab;
}
