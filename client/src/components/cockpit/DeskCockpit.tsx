import type { ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest, ApiError } from "@/lib/queryClient";
import { useRosterScope } from "@/pages/workforce/Roster";
import { CockpitPanel } from "./CockpitPanel";
import {
  listFromBody,
  mapCampaignResponsesToItems,
  mapReviewInboxToItems,
  mapThreadsToInboxItems,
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
const INBOX_THREADS_KEY = ["/api/inbox/threads", "open"] as const;
const CAMPAIGN_RESPONSES_KEY = ["/api/campaigns/responses"] as const;

/** Open threads only. The inbox module's thread route, mounted under /api/inbox. */
const INBOX_THREADS_URL = "/api/inbox/threads?status=open";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Fetches a cockpit endpoint. A non-OK status throws with the reason, which the panel shows. */
async function getJson(url: string, label: string): Promise<unknown> {
  const res = await apiRequest("GET", url);
  if (!res.ok) {
    const hint = res.status === 404 ? ", the route is not mounted on this server" : "";
    throw new Error(`${label} unavailable (HTTP ${res.status}${hint}).`);
  }
  return res.json() as Promise<unknown>;
}

/** Reads GET /api/desk-mode. A failed read resolves to the default mode with a notice. */
function useDeskModeState(): { isLoading: boolean; resolved: ResolvedDeskMode } {
  const query = useQuery({
    queryKey: DESK_MODE_KEY,
    queryFn: () => getJson("/api/desk-mode", "Desk mode"),
    retry: false,
  });
  const outcome: DeskModeOutcome | null = query.isError
    ? { ok: false, reason: errorText(query.error, "request failed") }
    : query.isSuccess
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

/** Open conversation threads only. Calls are never read here. */
function useInboxCards() {
  const query = useQuery({
    queryKey: INBOX_THREADS_KEY,
    queryFn: () => getJson(INBOX_THREADS_URL, "Inbox threads"),
    retry: false,
  });
  // A 404 means the thread route is not mounted yet. That is "not connected", not a failure.
  const notConnected = query.error instanceof Error && query.error.message.includes("HTTP 404");
  return {
    items: mapThreadsToInboxItems(listFromBody(query.data)),
    isLoading: query.isLoading,
    error: query.error && !notConnected ? errorText(query.error, "Inbox threads could not be read.") : null,
    footnote: notConnected ? "The inbox is not connected on this server yet." : null,
  };
}

/** Campaign responses from /api/campaigns/responses. */
function useCampaignResponses() {
  const query = useQuery({
    queryKey: CAMPAIGN_RESPONSES_KEY,
    queryFn: () => getJson("/api/campaigns/responses", "Campaign responses"),
    retry: false,
  });
  return {
    items: mapCampaignResponsesToItems(listFromBody(query.data)),
    isLoading: query.isLoading,
    error: query.error ? errorText(query.error, "Campaign responses could not be read.") : null,
    footnote: sourceNote(query.data, "eventsSource"),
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

function CampaignResponsesPanel() {
  const data = useCampaignResponses();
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

const PANEL_COMPONENTS: Record<CockpitPanelId, ComponentType> = {
  workforce_activity: WorkforceActivityPanel,
  needs_attention: NeedsAttentionPanel,
  inbox: InboxPanel,
  campaign_responses: CampaignResponsesPanel,
};

/**
 * The cockpit. The panels come from GET /api/desk-mode: workforce shows the workforce panels,
 * comms shows the communications panels. A failed read uses workforce and shows a notice.
 */
export function DeskCockpit() {
  const { isLoading, resolved } = useDeskModeState();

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
      <LeftPanel />
      <RightPanel />
    </section>
  );
}
