import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Home, Users, Calendar, FileText, Briefcase, Wallet, Wrench, Workflow, UserCheck, Bot, MessageSquare } from "lucide-react";
import { AuthStorage } from "@/lib/auth-storage";
import { TeamAuth } from "@/lib/team-auth";
import { apiRequest } from "@/lib/queryClient";
import { workspaceActorId } from "@/lib/workspace-company-request";
import { workspaceFeatures, workspaceRole, type WorkspaceRole } from "@/lib/workspace-navigation";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };
const icons = { home: Home, customers: UserCheck, calendar: Calendar, quote: FileText, job: Briefcase, invoice: Wallet, service: Wrench, team: Users, automation: Workflow, intelligence: Bot, offline: Wrench, chat: MessageSquare } as const;

// Read the existing native membership endpoint. No local role inference and
// no permission changes; JWT decoding is only the existing stale-scope check.
export function useWorkspaceNavigation() {
  const [, invalidate] = useState(0);
  const native = Boolean(AuthStorage.getToken()) && !TeamAuth.isAuthenticated();
  const companies = useQuery({
    queryKey: ["/api/auth/companies"],
    queryFn: async () => (await apiRequest("GET", "/api/auth/companies")).json() as Promise<CompanyList>,
    enabled: native, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true,
  });
  useEffect(() => {
    const check = () => invalidate(value => value + 1);
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    return () => { window.removeEventListener("storage", check); window.removeEventListener("focus", check); };
  }, []);
  let role: WorkspaceRole = null;
  let companyId = "", actorId = "";
  if (native && companies.isSuccess && companies.isFetchedAfterMount && !companies.isFetching && !AuthStorage.isSessionTimedOut()) {
    const active = companies.data.companies.find(company => company.id === companies.data.activeCompanyId);
    if (active) {
      try { const actor = workspaceActorId(AuthStorage.getAuthHeader(), active.id); role = workspaceRole(active.role); if (role) { companyId = active.id; actorId = actor; } }
      catch { /* do not display stale company-specific features */ }
    }
  }
  const features = workspaceFeatures(role, import.meta.env.VITE_OFFLINE_FIELD_OPERATIONS_ENABLED === "true", import.meta.env.VITE_PROCUREMENT_ENABLED === "true")
    .map(feature => ({ ...feature, icon: icons[feature.icon] }));
  return { role, companyId, actorId, manager: role === "owner" || role === "admin", features };
}
