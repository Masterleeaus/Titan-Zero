/** Read-only legacy flow history. Native Bookings is the only active scheduling authority. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { useRosterScope } from "@/pages/workforce/Roster";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const row = z.object({
  id:z.string(),companyId:z.string(),userId:z.string(),contactName:z.string(),contactPhone:z.string(),
  contactEmail:z.string().nullable(),appointmentDate:z.string(),appointmentTime:z.string(),
  duration:z.number(),serviceName:z.string().nullable(),status:z.string(),notes:z.string().nullable(),statusReason:z.string().nullable(),
});
const PAGE_LIMIT=100;
function History({companyId,actorId}:{companyId:string;actorId:string}) {
  const [offset,setOffset]=useState(0);
  const query=useQuery({
    queryKey:["legacy-appointment-history",companyId,actorId,offset],
    queryFn:async()=>{
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      const data=await (await apiRequest("GET","/api/flow-automation/appointments?offset="+offset,undefined,{expectedCompanyId:companyId,expectedActorId:actorId})).json();
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      const items=z.array(row).max(PAGE_LIMIT).parse(data);
      if(items.some(item=>item.companyId!==companyId||item.userId!==actorId))throw Error("History scope changed. Reload before viewing.");
      return items;
    },staleTime:0,retry:false,refetchOnMount:"always",refetchOnWindowFocus:true,
  });
  try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}
  catch{return <p role="alert">Your company or user session changed. Reload to view appointment history.</p>;}
  return <Card className="space-y-3 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Historical records (read-only)</h2>
    {query.isFetching&&<p role="status">Checking history…</p>}
    {query.isError&&<p role="alert">Appointment history is unavailable for this company or account. Reload and try again.</p>}
    {!query.isFetching&&query.isSuccess&&query.isFetchedAfterMount&&<>
      {query.data.length===0&&<p>No historical records on this page.</p>}
      {query.data.map(item=><article key={item.id} className="space-y-1 rounded border p-3">
        <p className="font-medium">{item.contactName} · {item.status}</p>
        <p>{item.appointmentDate} {item.appointmentTime} · {item.duration} min</p>
        {item.serviceName&&<p>{item.serviceName}</p>}
        {item.contactPhone&&<p>{item.contactPhone}</p>}{item.contactEmail&&<p>{item.contactEmail}</p>}
        {item.notes&&<p className="break-words">{item.notes}</p>}
        {item.statusReason&&<p className="break-words">{item.statusReason}</p>}
      </article>)}
      <div className="flex gap-2">
        {offset>0&&<Button variant="outline" onClick={()=>setOffset(offset-PAGE_LIMIT)}>Previous page</Button>}
        {query.data.length===PAGE_LIMIT&&offset<1000000&&<Button variant="outline" onClick={()=>setOffset(offset+PAGE_LIMIT)}>Older records</Button>}
        <Button variant="outline" onClick={()=>void query.refetch()}>Refresh history</Button>
      </div>
    </>}
  </Card>;
}
export default function LegacyAppointmentHistoryPage() {
  const scope=useRosterScope();
  return <div className="space-y-4">
    <h1 className="text-2xl font-semibold">Legacy appointment history</h1>
    <p>These old flow appointments are historical records, not current native bookings. Changes, calendar sync and voice booking through this retired calendar are unavailable.</p>
    {scope.loading?<p role="status">Checking company access…</p>:scope.valid?
      <><Button asChild><a href="/app/bookings">Open native Bookings</a></Button><History key={scope.companyId+":"+scope.actorId} companyId={scope.companyId} actorId={scope.actorId}/></>:
      <p role="alert">A current native company owner or administrator is required to view these records. Ask the company owner to review the history or manage bookings in the native workspace.</p>}
  </div>;
}
