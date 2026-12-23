/**
 * Workforce roster: scoped agent list and fixed MVP coordinator setup.
 * Detailed agent views remain unavailable until their server contract is mounted.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { IntelligenceHomeLink } from "@/components/business/IntelligenceNavigation";
import { apiRequest } from "@/lib/queryClient";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  loadErrorMessage,
  MVP_COORDINATORS, coordinatorState, coordinatorCreateInput, teamLabel, type MvpCoordinator,
  rosterStatusLabel,
  sortRoster,
  tierLabel,
  toRosterItems,
  type RosterItem,
} from "./workforce-screen-logic";

export const ROSTER_QUERY_KEY = ["/api/workforce/agents"] as const;

async function fetchRoster(companyId: string, actorId: string): Promise<RosterItem[]> {
  const res = await apiRequest("GET", "/api/workforce/agents", undefined, { expectedCompanyId: companyId, expectedActorId: actorId });
  if (!res.ok) {
    const error = new Error(loadErrorMessage(res.status)) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  const body = (await res.json()) as { items?: unknown };
  if (!Array.isArray(body.items) || !currentScope(companyId, actorId)) throw new Error('Roster session changed. Reload the workspace.');
  return sortRoster(toRosterItems(body.items));
}

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };
function currentScope(companyId: string, actorId: string): boolean {
  try { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId); return true; }
  catch { return false; }
}
export function useRosterScope() {
  const companies = useQuery({
    queryKey: ["/api/auth/companies"], queryFn: async () => (await apiRequest("GET", "/api/auth/companies")).json() as Promise<CompanyList>,
    retry: false, refetchOnMount: "always", staleTime: 0,
  });
  const company = companies.data?.companies.find(item => item.id === companies.data.activeCompanyId);
  let actorId = "";
  if (company && ["owner", "admin"].includes(company.role ?? "")) {
    try { actorId = workspaceActorId(AuthStorage.getAuthHeader(), company.id); } catch { /* no stale scope */ }
  }
  const companyId = actorId ? company?.id ?? "" : "";
  const [scopeValid, setScopeValid] = useState(false);
  useEffect(() => {
    const check = () => setScopeValid(Boolean(companyId && actorId && currentScope(companyId, actorId)));
    check();
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    return () => { window.removeEventListener("storage", check); window.removeEventListener("focus", check); };
  }, [companyId, actorId]);
  const valid = scopeValid && Boolean(companyId && actorId && currentScope(companyId, actorId)) && !companies.isError;
  return { companyId, actorId, valid, loading: companies.isPending || companies.isFetching, scopeError: companies.isError };
}
export function useScopedRoster() {
  const scope = useRosterScope();
  const queryKey = [...ROSTER_QUERY_KEY, scope.companyId, scope.actorId] as const;
  const query = useQuery({
    queryKey, queryFn: () => fetchRoster(scope.companyId, scope.actorId),
    enabled: scope.valid, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true, retry: false,
  });
  return { ...scope, queryKey, query };
}
function CoordinatorSetup({ items, companyId, actorId, queryKey }: { items: RosterItem[]; companyId: string; actorId: string; queryKey: readonly string[] }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  async function create(team: MvpCoordinator) {
    if (pending.current || !currentScope(companyId, actorId) || coordinatorState(items, team) !== "missing") return;
    pending.current = true; setBusy(true); setError("");
    try {
      await apiRequest("POST", "/api/workforce/coordinators", coordinatorCreateInput(team), { expectedCompanyId: companyId, expectedActorId: actorId });
      if (active.current && currentScope(companyId, actorId)) await client.invalidateQueries({ queryKey });
    } catch {
      if (active.current && currentScope(companyId, actorId)) {
        setError("Could not confirm creation. Refresh the roster before trying again.");
        await client.invalidateQueries({ queryKey });
      }
    } finally { pending.current = false; if (active.current) setBusy(false); }
  }
  return <Card className="space-y-3 p-5">
    <h2 className="text-xl font-semibold">MVP team coordinators</h2>
    <p className="text-sm text-muted-foreground">Create a coordinator with Assist autonomy and no tool permissions. This does not activate automated duties or enable a paid plan.</p>
    {MVP_COORDINATORS.map(team => {
      const state = coordinatorState(items, team);
      return <div key={team.teamId} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span>{team.name}</span>
        {state === "missing" ? <Button disabled={busy} onClick={() => void create(team)}>Create coordinator</Button> :
          <Badge variant="outline">{state === "ready" ? "Coordinator active" : "Check existing agents"}</Badge>}
      </div>;
    })}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </Card>;
}

export function RosterRow({ item }: { item: RosterItem }) {
  return (
    <li>
        <Card className="p-5 text-lg">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold leading-snug break-words">{item.name}</p>
              <p className="text-base text-muted-foreground break-words">Role: {item.roleId}</p>
              <p className="text-base text-muted-foreground">{teamLabel(item.teamId)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="text-base px-3 py-1">
                {tierLabel(item.autonomy)}
              </Badge>
              <Badge variant="secondary" className="text-base px-3 py-1">
                {rosterStatusLabel(item.status)}
              </Badge>
            </div>
          </div>
        </Card>
    </li>
  );
}

export default function Roster() {
  const { query, queryKey, valid, loading, scopeError, companyId, actorId } = useScopedRoster();

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 p-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold">Agent Teams · Roster</h1>
        <p className="text-lg text-muted-foreground">Every agent in your company, with its role and state.</p>
        {valid && !loading && <div><IntelligenceHomeLink/><p className="flex flex-wrap gap-4"><Link href="/app/workforce/hierarchy" className="underline underline-offset-4">View hierarchy</Link><Link href="/app/workforce/tasks" className="underline underline-offset-4">View tasks</Link><Link href="/app/workforce/usage" className="underline underline-offset-4">View usage and spend</Link><Link href="/app/workforce/controls" className="underline underline-offset-4">Workforce controls</Link></p></div>}
      </header>

      {(!valid && !loading) && <p role="alert">{scopeError ? 'Could not verify company access.' : 'Select an owner or administrator company session.'}</p>}
      {(loading || (valid && query.isLoading)) && (
        <p role="status" className="text-lg text-muted-foreground">
          Loading roster...
        </p>
      )}

      {valid && query.error && (
        <p role="alert" className="text-lg text-destructive">
          {query.error instanceof Error ? query.error.message : loadErrorMessage(null)}
        </p>
      )}

      {valid && !loading && !query.isFetching && !query.error && query.data && <CoordinatorSetup key={companyId + ':' + actorId} items={query.data} companyId={companyId} actorId={actorId} queryKey={queryKey} />}
      {valid && !loading && !query.error && query.data && query.data.length === 0 && (
        <p className="text-lg text-muted-foreground">No agents yet.</p>
      )}

      {valid && !loading && !query.error && query.data && query.data.length > 0 && (
        <ul className="space-y-4" aria-label="Agents">
          {query.data.map((item) => (
            <RosterRow key={item.id} item={item} />
          ))}
        </ul>
      )}
    </main>
  );
}
