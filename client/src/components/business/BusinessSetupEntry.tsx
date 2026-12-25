import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { scopedRows } from "@/lib/customer-directory";
import { servicesPath, type Service } from "@/lib/business-service-form";
import { bookingBase, calendarRows, type Calendar } from "@/lib/business-booking-form";
import { setupBookingsPath } from "@/lib/business-setup-review";
import { setupPreferenceKey, setupReviewHidden, saveSetupReviewPreference, showSetupEntry } from "@/lib/setup-presentation";
import { BusinessSetupProgress } from "./BusinessSetupProgress";

function SetupStatus({companyId,actorId}:{companyId:string;actorId:string}){
  const [scopeLost,setScopeLost]=useState(false);
  const preferenceKey=setupPreferenceKey(companyId,actorId);
  const [reviewHidden,setReviewHidden]=useState(()=>{try{return setupReviewHidden(window.localStorage,preferenceKey);}catch{return false;}});
  const scope={expectedCompanyId:companyId,expectedActorId:actorId};
  function checkScope(){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);if(AuthStorage.isSessionTimedOut())throw Error("Session expired.");}
  useEffect(()=>{
    const check=()=>{try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}catch{setScopeLost(true);}};
    check();window.addEventListener("storage",check);window.addEventListener("focus",check);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[companyId,actorId]);
  const query=useQuery({
    queryKey:["business-setup-entry",companyId,actorId],enabled:!scopeLost,retry:false,staleTime:0,gcTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,
    queryFn:async()=>{
      checkScope();
      const [serviceResponse,calendarResponse]=await Promise.all([
        apiRequest("GET",servicesPath+"?includeInactive=false",undefined,scope),
        apiRequest("GET",bookingBase+"/calendars",undefined,scope),
      ]);
      const serviceBody=await serviceResponse.json() as {data:Service[]};
      const calendarBody=await calendarResponse.json() as {data:Calendar[]};
      checkScope();
      const services=scopedRows(serviceBody.data,companyId);
      if(services.some(service=>typeof service.active!=="boolean"))throw Error("Service state unavailable");
      return {serviceReady:services.some(service=>service.active),calendarReady:calendarRows(calendarBody.data).length>0};
    }
  });
  if(scopeLost)return null;
  try{checkScope();}catch{return null;}
  if(query.isError)return <Card className="space-y-2 p-4"><h2 className="font-semibold">Business setup</h2><p role="alert" className="text-sm">Your setup status could not be checked. No changes were made.</p><Button variant="outline" onClick={()=>void query.refetch()}>Retry setup check</Button></Card>;
  if(!query.isSuccess||!query.isFetchedAfterMount||query.isFetching)return null;
  const {serviceReady,calendarReady}=query.data;
  if(!showSetupEntry(serviceReady,calendarReady,reviewHidden))return null;
  const essentialSaved=serviceReady&&calendarReady;
  const hideReview=()=>{try{checkScope();}catch{setScopeLost(true);return;}try{saveSetupReviewPreference(window.localStorage,preferenceKey,true);}catch{/* optional */}setReviewHidden(true);};
  return <Card className="space-y-3 p-4 md:p-6" data-testid="business-setup-entry">
    <div><h2 className="text-lg font-semibold">{essentialSaved?"Your services and calendar are saved":"Set up your business"}</h2>
    <p className="text-sm text-muted-foreground">{essentialSaved?"Review optional staffing and Smart Tasks, or continue to booking availability. No external connection is required.":"Start with one priced service and your business hours. Your saved work is retained, and no AI provider is required."}</p></div>
    <BusinessSetupProgress serviceReady={serviceReady} calendarReady={calendarReady}/>
    <div className="flex flex-wrap items-center gap-2">
      {essentialSaved?<><Button asChild><Link href={setupBookingsPath}>Open bookings</Link></Button><Button variant="outline" asChild><Link href="/app/services">Review setup</Link></Button><Button variant="ghost" onClick={hideReview}>Hide setup reminder</Button></>:<Button asChild><Link href="/app/services">{serviceReady?"Confirm business hours":"Choose your first service"}</Link></Button>}
    </div>
    {essentialSaved&&<p className="text-xs text-muted-foreground">You can review setup again under Services. Availability and prices are checked when booking.</p>}
  </Card>;
}

export function BusinessSetupEntry({companyId,actorId}:{companyId:string;actorId:string}){
  return <SetupStatus key={companyId+":"+actorId} companyId={companyId} actorId={actorId}/>;
}
