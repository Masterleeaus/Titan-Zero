/**
 * Company picker for the account menu (#471 phase 2).
 * Shown only when the signed-in user belongs to more than one company.
 * The server checks the membership and issues new tokens; the page then reloads so no
 * data cached for the previous company stays on screen.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Building2, Check } from "lucide-react";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ensureValidToken, queryClient } from "@/lib/queryClient";
import { withAuthDeadline } from "@/lib/auth-transport";
import { workspaceIdentity } from "@/lib/workspace-company-request";
import { useToast } from "@/hooks/use-toast";
import { AuthStorage } from "@/lib/auth-storage";
import { purgePwaCaches } from "@/lib/pwa";

interface CompanyList {
  activeCompanyId: string | null;
  companies: Array<{ id: string; name: string | null }>;
}

// A dropdown item can unmount while the intentional server request is in flight.
// Keep only a boolean across menu instances, never a session token.
let companySwitchInFlight = false;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function nativeHeader(): string | null {
  const native = AuthStorage.getToken();
  const header = AuthStorage.getAuthHeader();
  return native && !AuthStorage.getTeamToken() && header === "Bearer " + native && !AuthStorage.isSessionTimedOut() ? header : null;
}
function companyList(value: unknown, active: string): CompanyList | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as CompanyList;
  if (v.activeCompanyId !== active || !Array.isArray(v.companies) || !v.companies.every(c => c && typeof c.id === "string" && uuid.test(c.id) && (c.name === null || typeof c.name === "string"))) return null;
  const ids = v.companies.map(c => c.id);
  return new Set(ids).size === ids.length && ids.includes(active) ? v : null;
}

export function CompanySwitcher() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [switching, setSwitching] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const mounted = useRef(true);
  const observed = useRef(nativeHeader());
  const confirmed = useRef<{ header: string; epoch: number } | null>(null);
  useEffect(() => {
    mounted.current = true;
    const refresh = () => {
      const current = nativeHeader();
      if (current !== observed.current) {
        observed.current = current;
        confirmed.current = null;
        setEpoch(value => value + 1);
      }
    };
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 1000);
    return () => { mounted.current = false; window.removeEventListener("storage", refresh); window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, []);
  const identity = workspaceIdentity(nativeHeader());
  const { data, isFetchedAfterMount, isFetching, isError } = useQuery<CompanyList>({
    queryKey: ["company-switcher", identity?.companyId ?? null, identity?.actorId ?? null, epoch],
    enabled: !!identity, staleTime: 0, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always", retry: false,
    queryFn: async ({ signal }) => {
      if (!nativeHeader() || !await ensureValidToken()) throw new Error("Company list unavailable");
      const captured = nativeHeader();
      const original = workspaceIdentity(captured);
      if (!identity || !captured || captured !== observed.current || !original || original.companyId !== identity.companyId || original.actorId !== identity.actorId) throw new Error("Company list unavailable");
      const body: unknown = await withAuthDeadline(async requestSignal => {
        const response = await fetch("/api/auth/companies", { headers: { Authorization: captured }, credentials: "omit", cache: "no-store", signal: requestSignal });
        if (!response.ok) throw new Error("Company list unavailable");
        return response.json();
      }, undefined, signal);
      const verified = companyList(body, original.companyId);
      if (!verified || nativeHeader() !== captured || observed.current !== captured || signal.aborted || original.companyId !== identity.companyId || original.actorId !== identity.actorId) throw new Error("Company list changed");
      confirmed.current = { header: captured, epoch };
      return verified;
    },
  });

  if (!identity || !data || !isFetchedAfterMount || isFetching || isError ||
      confirmed.current?.header !== nativeHeader() || confirmed.current?.epoch !== epoch ||
      data.activeCompanyId !== identity.companyId || data.companies.length < 2) return null;

  const switchTo = async (companyId: string) => {
    if (companySwitchInFlight || switching || companyId === data.activeCompanyId) return;
    const originalToken = AuthStorage.getToken();
    const originalTeam = AuthStorage.getTeamToken();
    const originalHeader = AuthStorage.getAuthHeader();
    const original = workspaceIdentity(originalHeader);
    const sameOriginal = () => AuthStorage.getToken() === originalToken && AuthStorage.getTeamToken() === originalTeam && AuthStorage.getAuthHeader() === originalHeader && !AuthStorage.isSessionTimedOut();
    const failure = () => toast({ title: t("nav.companySwitchUnconfirmed", { defaultValue: "Company switch not confirmed" }), description: t("nav.companySwitchRetry", { defaultValue: "Please sign in again or reopen your account menu before continuing." }), variant: "destructive" });
    if (!originalToken || originalTeam || typeof originalHeader !== "string" || originalHeader !== "Bearer " + originalToken ||
        confirmed.current?.header !== originalHeader || confirmed.current?.epoch !== epoch || !original ||
        data.activeCompanyId !== original.companyId || !uuid.test(companyId) || !data.companies.some(company => company.id === companyId) || !sameOriginal()) { failure(); return; }
    companySwitchInFlight = true;
    setSwitching(companyId);
    try {
      if (!await ensureValidToken() || !sameOriginal()) { failure(); return; }
      const body: unknown = await withAuthDeadline(async signal => {
        const response = await fetch("/api/auth/switch-company", { method: "POST", headers: { "Content-Type": "application/json", Authorization: originalHeader }, credentials: "same-origin", cache: "no-store", redirect: "error", signal, body: JSON.stringify({ companyId }) });
        if (!response.ok) throw new Error("Company switch unavailable");
        return response.json();
      });
      if (!sameOriginal()) return;
      const result = body as { token?: unknown; expiresIn?: unknown; companyId?: unknown; success?: unknown } | null;
      const candidate = typeof result?.token === "string" ? workspaceIdentity("Bearer " + result.token) : null;
      if (!candidate || result?.success === false || result?.companyId !== companyId || candidate.companyId !== companyId || candidate.actorId !== original.actorId ||
          typeof result.token !== "string" || typeof result.expiresIn !== "number" || !Number.isFinite(result.expiresIn) || result.expiresIn <= 0) { failure(); return; }
      const candidateToken = result.token;
      const sameCandidate = () => AuthStorage.getToken() === candidateToken && AuthStorage.getTeamToken() === originalTeam && AuthStorage.getAuthHeader() === "Bearer " + candidateToken;
      try {
        if (!AuthStorage.setToken(candidateToken) || !AuthStorage.setTokenExpiry(result.expiresIn) || !sameCandidate()) {
          if (AuthStorage.getToken() === candidateToken) AuthStorage.removeToken();
          failure(); return;
        }
      } catch {
        try { if (AuthStorage.getToken() === candidateToken) AuthStorage.removeToken(); } catch { /* partial persistence; no completion claim */ }
        failure(); return;
      }
      queryClient.clear();
      // Do not leave the previous page mounted indefinitely after session rotation.
      try { await withAuthDeadline(async () => { await purgePwaCaches(); }); } catch { /* best-effort cache cleanup; the current session still needs a reload */ }
      if (sameCandidate()) window.location.reload();
    } catch { if (sameOriginal()) failure(); }
    finally { companySwitchInFlight = false; if (mounted.current) setSwitching(null); }
  };

  return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">
        {t("nav.switchCompany", { defaultValue: "Switch company" })}
      </DropdownMenuLabel>
      {data.companies.map((company, index) => {
        const active = company.id === data.activeCompanyId;
        const name = company.name || `${t("nav.companyFallbackName", { defaultValue: "Company" })} ${index + 1}`;
        return (
          <DropdownMenuItem
            key={company.id}
            onSelect={event => { event.preventDefault(); void switchTo(company.id); }}
            disabled={switching !== null}
            className="cursor-pointer"
            data-testid={`button-switch-company-${company.id}`}
          >
            <Building2 className="mr-2 h-4 w-4" />
            <span className="flex-1 truncate">{name}</span>
            {active && <Check className="ml-2 h-4 w-4" aria-label="Current company" />}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
    </>
  );
}
