/**
 * Activity stream container for the Desk dashboard.
 *
 * Reads GET /api/workforce/activity and renders ActivityStream, the only place swipe gestures live.
 *   - Swipe left archives the card. Archiving is kept in this browser session only; the server has no archive store yet.
 *   - Read-only native feed. Right swipe does not approve or dispatch any work.
 *   - Members get a 403 from the server, so the panel renders nothing for them.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, ApiError } from "@/lib/queryClient";
import { useRosterScope } from "@/pages/workforce/Roster";
import { ActivityStream } from "./ActivityStream";
import type { ActivityItem } from "./ActivityCard";

const ACTIVITY_PATH = "/api/workforce/activity";
interface ActivityFeedBody {items?: ActivityItem[];truncated?:boolean;}

export function ActivityStreamPanel() {
  const scope=useRosterScope();
  const allowed=scope.valid&&!scope.loading;
  const [archived,setArchived]=useState<ReadonlySet<string>>(()=>new Set());
  const key=(id:string)=>scope.companyId+":"+scope.actorId+":"+id;
  const query=useQuery({
    queryKey:[ACTIVITY_PATH,scope.companyId,scope.actorId],
    queryFn:async()=> (await apiRequest("GET",ACTIVITY_PATH,undefined,{expectedCompanyId:scope.companyId,expectedActorId:scope.actorId})).json() as Promise<ActivityFeedBody>,
    enabled:allowed,retry:false,staleTime:0,refetchOnMount:"always",
  });
  if(!allowed||(query.error instanceof ApiError&&query.error.status===403))return null;
  const visible=query.isSuccess&&!query.isFetching&&Array.isArray(query.data.items)?
    query.data.items.filter(item=>!archived.has(key(item.id))).map(({suggestedAction:_unused,...item})=>item):[];
  return <section data-testid="activity-stream-panel" className="space-y-2">
    <h2 className="text-base font-semibold">Activity</h2>
    {query.isError?<p role="alert" className="text-sm text-destructive">Workforce records could not be read. Try again later.</p>:
    <><ActivityStream items={visible} loading={query.isFetching}
      onArchive={id=>setArchived(prev=>new Set(prev).add(key(id)))} onAccept={()=>undefined}/>
      {!query.isFetching&&<p className="text-xs text-muted-foreground">Recent recorded activity only. Approvals require separate review.</p>}</>}
  </section>;
}
