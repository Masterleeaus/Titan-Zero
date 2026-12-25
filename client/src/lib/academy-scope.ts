import { workspaceIdentity } from "./workspace-company-request.ts";

export type AcademyRole = "owner" | "admin" | "member";
export type LearnerScope = { companyId: string; actorId: string; role: AcademyRole };

// The server's membership response must match the very same native bearer
// captured for the request, not just the same company/actor after a refresh.
export function verifiedAcademyScope(body: unknown, before: string | null, after: string | null): LearnerScope | null {
  if (!before || before !== after) return null;
  const identity = workspaceIdentity(before);
  if (!identity || !body || typeof body !== "object" || Array.isArray(body)) return null;
  const response = body as { activeCompanyId?: unknown; companies?: unknown };
  if (response.activeCompanyId !== identity.companyId || !Array.isArray(response.companies)) return null;
  const active = response.companies.filter((row: unknown) => row && typeof row === "object" && !Array.isArray(row) && (row as {id?: unknown}).id === identity.companyId);
  if (active.length !== 1) return null;
  const role = active[0].role;
  if (role !== "owner" && role !== "admin" && role !== "member") return null;
  return { ...identity, role };
}
