import type { ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest, ApiError } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { useRosterScope } from "@/pages/workforce/Roster";
import { CockpitPanel } from "./CockpitPanel";
import {
  listFromBody,
  mapCampaignResponsesToItems,
  mapReviewInboxToItems,
  mapWorkforceActivityToItems,
  panelsForMode,
  resolveDeskMode,
  sourceNote,
  type CockpitItem,
  type CockpitPanelId,
  type DeskModeOutcome,
  type ResolvedDeskMode,
} from "./cockpit-logic";

const DESK_MODE_KEY = ["/api/desk-mode"] as const;
const CAMPAIGN_RESPONSES_KEY = ["/api/campaigns/responses"] as const;


function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Fetches a cockpit endpoint. A non-OK status throws with the reason, which the panel shows. */
type CockpitScope = {companyId:string; actorId:string};
const scopedReadOptions = {retry:false, staleTime:0, gcTime:0, refetchOnMount:"always", refetchOnWindowFocus:true} as const;
async function getJson(url: string, label: string, scope: CockpitScope): Promise<unknown> {
  const res = await apiRequest("GET", url, undefined, {expectedCompanyId:scope.companyId, expectedActorId:scope.actorId});
  if (!res.ok) {
    const hint = res.status === 404 ? ", the route is not mounted on this server" : "";
    throw new Error(`${label} unavailable (HTTP ${res.status}${hint}).`);
  }
  const body = await res.json() as unknown;
  checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), scope.companyId, scope.actorId);
  return body;
}

/** Reads GET /api/desk-mode. A failed read resolves to the default mode with a notice. */
function useDeskModeState(scope: CockpitScope): { isLoading: boolean; resolved: ResolvedDeskMode } {
  const query = useQuery({
    queryKey: [...DESK_MODE_KEY,scope.companyId,scope.actorId],
    queryFn: () => getJson("/api/desk-mode", "Desk mode", scope),
    ...scopedReadOptions,
  });
  const outcome: DeskModeOutcome | null = query.isError
    ? { ok: false, reason: errorText(query.error, "request failed") }
    : query.isSuccess && query.isFetchedAfterMount && !query.isFetching
      ? { ok: true, body: query.data }
      : null;
  return {
    isLoading: outcome === null,
    resolved: resolveDeskMode(outcome ?? { ok: false, reason: "loading" }),
  };
}

/** Current company scope, not stored platform role. Hide cached rows while
 * membership is being rechecked and never expose a direct approval mutation. */
function useNativeCockpitRead(path: "/api/workforce/activity" | "/api/workforce/review-inbox") {
  const scope = useRosterScope();
  const allowed = scope.valid && !scope.loading;
  const query = useQuery({
    queryKey: [path, scope.companyId, scope.actorId],
    queryFn: async () => (await apiRequest("GET", path, undefined, {expectedCompanyId:scope.companyId,expectedActorId:scope.actorId})).json() as Promise<unknown>,
    enabled: allowed,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const forbidden = query.error instanceof ApiError && query.error.status === 403;
  return { allowed, forbidden, body: allowed && query.isSuccess && !query.isFetching ? query.data : undefined,
    isLoading: allowed && query.isFetching,
    error: allowed && query.isError && !forbidden ? "Workforce records could not be read. Try again later." : null };
}

function useWorkforceActivity() {
  const [,setLocation] = useLocation();
  const data = useNativeCockpitRead("/api/workforce/activity");
  const onOpen = (item: CockpitItem) => { if(item.openHref)setLocation(item.openHref); };
  const onAction = (item: CockpitItem) => { if(item.action?.kind==="open")setLocation(item.action.href); };
  return {...data,items:mapWorkforceActivityToItems(listFromBody(data.body)).map(item=>
    item.kind==="needs_approval"?{...item,openHref:"/app/approvals",action:{kind:"open" as const,label:"Open approvals",href:"/app/approvals"}}:{...item,action:undefined}),
    footnote:data.body?"Recent recorded runs and approvals only.":null,onOpen,onAction };
}

function useReviewCards() {
  const [,setLocation] = useLocation();
  const data = useNativeCockpitRead("/api/workforce/review-inbox");
  return {...data,items:mapReviewInboxToItems(listFromBody(data.body)),
    footnote:data.body?"Recent runs and approvals only; tool-call exceptions are not included.":null,
    onOpen:(item:CockpitItem)=>{if(item.openHref)setLocation(item.openHref);},
    onAction:(item:CockpitItem)=>{if(item.action?.kind==="open")setLocation(item.action.href);} };
}

/** The old threads endpoint is not mounted in the native app. Keep its panel
 * truthful and do not probe an unverified communications or parent-token route. */
function useInboxCards() {
  return { items: [], isLoading: false, error: null, footnote: "The inbox is not connected on this server yet." };
}

/** Campaign responses from /api/campaigns/responses. */
function useCampaignResponses(scope: CockpitScope) {
  const query = useQuery({
    queryKey: [...CAMPAIGN_RESPONSES_KEY,scope.companyId,scope.actorId],
    queryFn: () => getJson("/api/campaigns/responses", "Campaign responses", scope),
    ...scopedReadOptions,
  });
  return {
    items: mapCampaignResponsesToItems(listFromBody(query.isSuccess && query.isFetchedAfterMount && !query.isFetching ? query.data : undefined)),
    isLoading: query.isPending || query.isFetching || !query.isFetchedAfterMount,
    error: query.error ? errorText(query.error, "Campaign responses could not be read.") : null,
    footnote: sourceNote(query.isSuccess && query.isFetchedAfterMount && !query.isFetching ? query.data : undefined, "eventsSource"),
  };
}

const noAction = () => undefined;

function WorkforceActivityPanel() {
  const data = useWorkforceActivity();
  // Hidden for members and when the server refuses the read with 403.
  if (!data.allowed || data.forbidden) return null;
  return (
    <CockpitPanel
      testId="cockpit-workforce-activity"
      title="Workforce activity"
      items={data.items}
      isLoading={data.isLoading}
      error={data.error}
      footnote={data.footnote}
      emptyText="No activity in the recent records read."
      onOpen={data.onOpen}
      onAction={data.onAction}
    />
  );
}

function NeedsAttentionPanel() {
  const data = useReviewCards();
  if (!data.allowed || data.forbidden) return null;
  return (
    <CockpitPanel
      testId="cockpit-needs-attention"
      title="Needs attention"
      items={data.items}
      isLoading={data.isLoading}
      error={data.error}
      emptyText="No exceptions in the recent records read."
      footnote={data.footnote}
      onOpen={data.onOpen}
      onAction={data.onAction}
    />
  );
}

function InboxPanel() {
  const data = useInboxCards();
  return (
    <CockpitPanel
      testId="cockpit-inbox"
      title="Inbox"
      items={data.items}
      isLoading={data.isLoading}
      error={data.error}
      emptyText="No open conversations."
      footnote={data.footnote}
      onOpen={noAction}
      onAction={noAction}
    />
  );
}

function CampaignResponsesPanel(scope: CockpitScope) {
  const data = useCampaignResponses(scope);
  return (
    <CockpitPanel
      testId="cockpit-campaign-responses"
      title="Campaign responses"
      items={data.items}
      isLoading={data.isLoading}
      error={data.error}
      footnote={data.footnote}
      emptyText="No campaign responses have been recorded yet."
      onOpen={noAction}
      onAction={noAction}
    />
  );
}

const PANEL_COMPONENTS: Record<CockpitPanelId, ComponentType<CockpitScope>> = {
  workforce_activity: WorkforceActivityPanel,
  needs_attention: NeedsAttentionPanel,
  inbox: InboxPanel,
  campaign_responses: CampaignResponsesPanel,
};

/**
 * The cockpit. The panels come from GET /api/desk-mode: workforce shows the workforce panels,
 * comms shows the communications panels. A failed read uses workforce and shows a notice.
 */
export function DeskCockpit(scope: CockpitScope) {
  const { isLoading, resolved } = useDeskModeState(scope);

  if (isLoading) {
    return (
      <section aria-label="Cockpit" className="grid grid-cols-1 lg:grid-cols-2 gap-6" data-testid="desk-cockpit">
        <Skeleton className="h-48 w-full rounded-lg" />
        <Skeleton className="h-48 w-full rounded-lg" />
      </section>
    );
  }

  const [left, right] = panelsForMode(resolved.mode);
  const LeftPanel = PANEL_COMPONENTS[left];
  const RightPanel = PANEL_COMPONENTS[right];
  return (
    <section
      aria-label="Cockpit"
      className="grid grid-cols-1 lg:grid-cols-2 gap-6"
      data-testid="desk-cockpit"
      data-mode={resolved.mode}
    >
      {resolved.notice && (
        <p role="status" className="col-span-full text-xs text-muted-foreground" data-testid="cockpit-mode-notice">
          {resolved.notice}
        </p>
      )}
      <LeftPanel {...scope} />
      <RightPanel {...scope} />
    </section>
  );
}
