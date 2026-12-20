/**
 * Workforce hierarchy. Read-only view of coordinator and team relations taken from the roster data.
 *
 * Reads GET /api/workforce/agents through apiRequest (same cache entry as the roster screen).
 * Agents nest under their coordinator. Relations the roster does not carry are shown as such,
 * never inferred from role names.
 */
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  buildHierarchy,
  loadErrorMessage,
  rosterStatusLabel,
  teamLabel,
  type HierarchyNode,
} from "./workforce-screen-logic";
import { useScopedRoster } from "./Roster";
import { blockerLabels, parseDelegationPreview } from "./delegation-preview-logic";

function HierarchyRow({ node }: { node: HierarchyNode }) {
  const { item } = node;
  return (
    <li style={{ marginLeft: `${Math.min(node.depth, 6) * 1.5}rem` }}>
        <Card className="p-4 text-lg">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold leading-snug break-words">{item.name}</p>
              <p className="text-base text-muted-foreground break-words">Role: {item.roleId}</p>
              {node.depth === 0 && <p className="text-base text-muted-foreground">Top level</p>}
              {node.depth > 0 && <p className="text-base text-muted-foreground">Reports to a coordinator above</p>}
              {node.coordinatorMissing && (
                <p className="text-base text-destructive">Coordinator is not in the roster</p>
              )}
              {node.inCycle && (
                <p className="text-base text-destructive">Coordinator loop: check this agent&apos;s coordinator</p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="text-base px-3 py-1">
                {teamLabel(item.teamId)}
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

export default function Hierarchy() {
  const { query, valid, loading, companyId, actorId } = useScopedRoster();
  const preview=useQuery({
    queryKey:["workforce-delegation-preview",companyId,actorId],
    enabled:valid&&!loading,staleTime:0,retry:false,refetchOnMount:"always",refetchOnWindowFocus:true,
    queryFn:async()=>{
      const res=await apiRequest("GET","/api/workforce/delegation-preview",undefined,{expectedCompanyId:companyId,expectedActorId:actorId});
      const body:unknown=await res.json();
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      return parseDelegationPreview(body,companyId);
    }
  });

  const nodes = valid && !loading && !query.error && query.data ? buildHierarchy(query.data) : [];
  const hasCoordinatorData = query.data?.some((item) => item.coordinatorId !== null) ?? false;

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 p-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold">Hierarchy</h1>
        <p className="text-lg text-muted-foreground">
          Who coordinates whom, and which team each agent belongs to. Read only.
        </p>
        {valid && !loading && <Link href="/app/workforce/roster" className="underline underline-offset-4">Back to roster</Link>}
      </header>

      {!valid && !loading && <p role="alert">Select an owner or administrator company session.</p>}
      {(loading || (valid && query.isLoading)) && (
        <p role="status" className="text-lg text-muted-foreground">
          Loading hierarchy...
        </p>
      )}

      {valid && query.error && (
        <p role="alert" className="text-lg text-destructive">
          {query.error instanceof Error ? query.error.message : loadErrorMessage(null)}
        </p>
      )}

      {valid && !loading && !query.error && query.data && query.data.length === 0 && (
        <p className="text-lg text-muted-foreground">No agents yet.</p>
      )}

      {valid && !loading && !query.error && query.data && query.data.length > 0 && !hasCoordinatorData && (
        <p role="note" className="text-lg text-muted-foreground">
          The roster does not list coordinators yet, so every agent is shown at the top level.
        </p>
      )}

      {valid&&!loading&&<Card className="space-y-3 p-4" aria-label="MVP duty coordination preview">
        <h2 className="text-xl font-semibold">MVP duty coordination</h2>
        <p className="text-sm text-muted-foreground">Matches the planned duty roles to active agents on their recorded teams. This is a staffing preview, not a reporting line, permission grant, schedule activation or dispatch approval.</p>
        {preview.isFetching?<p role="status">Checking team staffing…</p>:preview.isError?<p role="alert">Could not verify team staffing.</p>:preview.data?.map(d=><div className="space-y-1 border-t pt-3" key={d.key}>
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{d.dutyId.replaceAll("-"," ")} · {teamLabel(d.teamId)}</p><Badge variant="outline">{d.staffingCandidate?"Staffing candidate":"Needs attention"}</Badge></div>
          <p className="text-sm break-words">Coordinator: {d.coordinatorAgentId??d.coordinatorRoleId+" (unresolved)"}</p>
          <p className="text-sm break-words">Specialist: {d.specialistAgentId??d.specialistRoleId+" (unresolved)"}</p>
          {d.blockers.map(b=><p key={b} className="text-sm text-destructive">{blockerLabels[b]}{b==="specialist_permissions_missing"&&d.missingToolCount!==null?" ("+d.missingToolCount+")":""}</p>)}
        </div>)}
        <button type="button" className="text-sm underline" disabled={preview.isFetching} onClick={()=>void preview.refetch()}>Refresh staffing preview</button>
      </Card>}

      {nodes.length > 0 && (
        <ul className="space-y-4" aria-label="Agent hierarchy">
          {nodes.map((node) => (
            <HierarchyRow key={node.item.id} node={node} />
          ))}
        </ul>
      )}
    </main>
  );
}
