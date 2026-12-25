type Action = "canCreate" | "canRead" | "canUpdate" | "canDelete";
type Permission = Record<Action, boolean>;
type Permissions = Record<string, Record<string, Permission>>;
const actions: Action[] = ["canCreate", "canRead", "canUpdate", "canDelete"];

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function own(value: Record<string, unknown> | null, key: string): unknown {
  return value && Object.hasOwn(value, key) ? value[key] : undefined;
}
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Display-only normalization; a missing or malformed permission never grants access. */
export function teamSidebarPresentation(value: unknown, adminOnly = false) {
  const root = record(value), member = record(own(root, "member")), team = record(own(root, "team"));
  const type = own(team, "type");
  if (!text(own(member, "id")).trim() || !text(own(team, "id")).trim() ||
      (type !== "admin" && type !== "user") || (adminOnly && type !== "admin")) return null;
  const first = text(own(member, "firstName")), last = text(own(member, "lastName")), email = text(own(member, "email"));
  const fallback = adminOnly ? "Admin Team Member" : "Team Member";
  const memberName = first && last ? first + " " + last : email || fallback;
  const memberInitial = (first[0] || email[0] || (adminOnly ? "A" : "T")).toUpperCase();
  const roleName = text(own(record(own(member, "role")), "name")) || fallback;
  const teamName = text(own(team, "name")) || (adminOnly ? "Admin team" : "Team");
  const raw = record(own(root, "permissions"));
  const permissions: Permissions = Object.create(null);
  let permissionsIncomplete = raw === null;
  for (const [section, sectionValue] of Object.entries(raw ?? {})) {
    const source = record(sectionValue);
    if (!source) { permissionsIncomplete = true; continue; }
    const target: Record<string, Permission> = Object.create(null);
    for (const [subsection, value] of Object.entries(source)) {
      const row = record(value);
      if (!row) { permissionsIncomplete = true; continue; }
      const allowed: Permission = { canCreate: false, canRead: false, canUpdate: false, canDelete: false };
      for (const action of actions) {
        const flag = own(row, action);
        if (Object.hasOwn(row, action) && typeof flag !== "boolean") permissionsIncomplete = true;
        allowed[action] = flag === true;
      }
      target[subsection] = allowed;
    }
    permissions[section] = target;
  }
  return { memberName, memberInitial, email, roleName, teamName, isAdminTeam: type === "admin", permissions, permissionsIncomplete };
}
