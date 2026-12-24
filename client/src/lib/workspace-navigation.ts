// Presentation registry for mounted native workspace features.
// The API and each page retain their existing authorization checks.
export type WorkspaceRole = "owner" | "admin" | "member" | null;
type IconKey = "home" | "customers" | "calendar" | "quote" | "job" | "invoice" | "service" | "team" | "automation" | "intelligence" | "offline" | "chat";
type Access = "all" | "membership" | "manager";
/** The six workspaces of the Command design (#1098), in display order. */
export const WORKSPACES = [
  { id: "command", labelKey: "sidebar.workspaceCommand", label: "Command" },
  { id: "customers", labelKey: "sidebar.workspaceCustomers", label: "Customers" },
  { id: "sales", labelKey: "sidebar.workspaceSales", label: "Sales" },
  { id: "operations", labelKey: "sidebar.workspaceOperations", label: "Operations" },
  { id: "finance", labelKey: "sidebar.workspaceFinance", label: "Finance" },
  { id: "intelligence", labelKey: "sidebar.workspaceIntelligence", label: "Intelligence" },
] as const;
export type WorkspaceId = (typeof WORKSPACES)[number]["id"];
type Feature = { id: string; href: string; labelKey: string; label: string; icon: IconKey; access: Access; workspace: WorkspaceId; shortcut?: boolean; offline?: boolean; attendance?: boolean; assets?: boolean };
export const WORKSPACE_FEATURES: readonly Feature[] = [
  { id: "home", href: "/app", labelKey: "nav.command", label: "Command", icon: "home", workspace: "command", access: "all" },
  { id: "customers", href: "/app/customers", labelKey: "nav.customers", label: "Customers", icon: "customers", workspace: "customers", access: "membership", shortcut: true },
  { id: "bookings", href: "/app/bookings", labelKey: "nav.businessBookings", label: "Bookings", icon: "calendar", workspace: "operations", access: "manager", shortcut: true },
  { id: "quotes", href: "/app/quotes", labelKey: "nav.businessQuotes", label: "Quotes", icon: "quote", workspace: "sales", access: "manager", shortcut: true },
  { id: "jobs", href: "/app/jobs", labelKey: "nav.businessJobs", label: "Jobs", icon: "job", workspace: "operations", access: "manager", shortcut: true },
  { id: "invoices", href: "/app/invoices", labelKey: "nav.businessInvoices", label: "Invoices", icon: "invoice", workspace: "finance", access: "manager", shortcut: true },
  { id: "services", href: "/app/services", labelKey: "nav.businessServices", label: "Services", icon: "service", workspace: "sales", access: "manager", shortcut: true },
  { id: "chat-widget", href: "/app/tools/widgets", labelKey: "nav.chatWidget", label: "Chat widget", icon: "chat", workspace: "sales", access: "manager" },
  { id: "my-visits", href: "/app/my-visits", labelKey: "nav.myVisits", label: "My visits", icon: "calendar", workspace: "operations", access: "membership", shortcut: true },
  { id: "attendance", href: "/app/attendance", labelKey: "nav.attendance", label: "Staff attendance", icon: "team", workspace: "operations", access: "membership", attendance: true },
  { id: "assets", href: "/app/assets", labelKey: "nav.assets", label: "Assets", icon: "service", workspace: "operations", access: "manager", assets: true },
  { id: "offline-visits", href: "/app/offline-visits", labelKey: "nav.offlineVisits", label: "Offline field operations", icon: "offline", workspace: "operations", access: "membership", offline: true },
  { id: "intelligence", href: "/app/intelligence", labelKey: "nav.intelligence", label: "Intelligence", icon: "intelligence", workspace: "intelligence", access: "membership", shortcut: true },
  { id: "smart-tasks", href: "/app/settings?tab=smart-tasks", labelKey: "nav.smartTasks", label: "Smart Tasks", icon: "automation", workspace: "intelligence", access: "manager", shortcut: true },
  { id: "team", href: "/app/settings?tab=team", labelKey: "team.tab", label: "Team", icon: "team", workspace: "operations", access: "manager", shortcut: true },
  { id: "workforce", href: "/app/workforce/roster", labelKey: "nav.workforceRoster", label: "AI Workforce", icon: "team", workspace: "intelligence", access: "manager" },
];
export function workspaceRole(value: unknown): WorkspaceRole {
  return value === "owner" || value === "admin" || value === "member" ? value : null;
}
export function workspaceFeatures(role: WorkspaceRole, offlineEnabled: boolean, procurementEnabled = false): Feature[] {
  const verified = workspaceRole(role);
  const manager = verified === "owner" || verified === "admin";
  const features: readonly Feature[] = procurementEnabled ? [...WORKSPACE_FEATURES, { id: "procurement", href: "/app/procurement", labelKey: "nav.procurement", label: "Materials & procurement", icon: "service", workspace: "operations", access: "manager" }] : WORKSPACE_FEATURES;
  return features.filter(feature =>
    (!feature.offline || offlineEnabled) &&
    (!feature.attendance || import.meta.env?.VITE_STAFF_ATTENDANCE_ENABLED==="true") &&
    (!feature.assets || import.meta.env?.VITE_BUSINESS_ASSETS_ENABLED==="true") &&
    (feature.access === "all" || (feature.access === "membership" && verified !== null) || (feature.access === "manager" && manager))
  );
}
/** Features grouped by workspace, in the six workspaces' order. Empty workspaces are left out, so nobody sees an empty heading. */
export function groupWorkspaceFeatures<T extends { workspace: WorkspaceId }>(features: readonly T[]) {
  return WORKSPACES.map(workspace => ({ ...workspace, features: features.filter(feature => feature.workspace === workspace.id) }))
    .filter(group => group.features.length > 0);
}
export function workspaceFeatureActive(href: string, pathname: string, search: string): boolean {
  const [path, query] = href.split("?");
  if (path === "/app") return pathname === "/app" || pathname === "/app/dashboard";
  if (path === "/app/workforce/roster") return pathname.startsWith("/app/workforce/");
  if (path !== pathname) return false;
  const tab = new URLSearchParams(query).get("tab");
  return !tab || new URLSearchParams(search).get("tab") === tab;
}
