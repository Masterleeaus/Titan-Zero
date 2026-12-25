type SystemCheck = { name: string; status: "success" | "warning" | "error"; message: string };
export type InstallerChecks = { checks: SystemCheck[]; canInstall: boolean };
export type InstallerSuccess = { success: true; message: string; admin: { email: string; id: string } };

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export function parseInstallerChecks(value: unknown): InstallerChecks | null {
  const body = record(value);
  if (!body || typeof body.canInstall !== "boolean" || !Array.isArray(body.checks) ||
      body.checks.length < 3 || body.checks.length > 64) return null;
  const checks: SystemCheck[] = [];
  const names = new Set<string>();
  for (const item of body.checks) {
    const row = record(item);
    if (!row || !text(row.name) || !text(row.message) || names.has(row.name) ||
        (row.status !== "success" && row.status !== "warning" && row.status !== "error")) return null;
    names.add(row.name);
    checks.push({ name: row.name, status: row.status, message: row.message });
  }
  for (const required of ["Node.js Version", "Database Connection", "Environment Variables"]) {
    if (!names.has(required)) return null;
  }
  if (body.canInstall !== !checks.some(row => row.status === "error")) return null;
  // Mandatory checks are success/error, never merely advisory warnings.
  if (body.canInstall && checks.some(row => ["Node.js Version", "Database Connection", "Environment Variables"].includes(row.name) && row.status !== "success")) return null;
  return { canInstall: body.canInstall, checks };
}

export function parseInstallerSuccess(value: unknown): InstallerSuccess | null {
  const body = record(value);
  const admin = record(body?.admin);
  if (!body || body.success !== true || !text(body.message) || !admin || !text(admin.email) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email) || !text(admin.id)) return null;
  return { success: true, message: body.message, admin: { email: admin.email, id: admin.id } };
}
