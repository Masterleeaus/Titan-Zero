import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import LegacyAppointmentHistoryPage from "@/pages/LegacyAppointmentHistoryPage";
import {AuthStorage} from "@/lib/auth-storage";
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222",actor="synthetic-owner";
const token=(co:string)=>"test."+btoa(JSON.stringify({companyId:co,userId:actor,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const check=(v:unknown,label:string)=>{if(!v)throw Error(label);};
async function waitFor(pred:()=>unknown,label:string){for(let i=0;i<120;i++){if(pred())return;await act(async()=>{await new Promise<void>(r=>setTimeout(r,20));});}throw Error(label);}
const text=()=>document.body.textContent??"";
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token(A)),"synthetic token unavailable");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 let co=A,role="owner",wrong=false,historyCalls=0;const requests:string[]=[];
 window.fetch=async(url,init)=>{
  const path=String(url),method=init?.method??"GET";requests.push(method+" "+path);
  check(method==="GET"&&path.startsWith("/api/"),"Unexpected no-read external request");
  check(new Headers(init?.headers).get("Authorization")==="Bearer "+token(co),"scope token mismatch");
  if(path==="/api/auth/companies")return Response.json({activeCompanyId:co,companies:[{id:co,role}]});
  check(path.startsWith("/api/flow-automation/appointments?offset=")&&role==="owner","unauthorized legacy history request");historyCalls++;
  return Response.json([{id:"old1",companyId:wrong?B:co,userId:actor,contactName:wrong?"FOREIGN RECORD":"Synthetic legacy history",contactPhone:"111",contactEmail:null,appointmentDate:"2026-01-01",appointmentTime:"09:00:00",duration:60,serviceName:"Synthetic cleaning",status:"scheduled",notes:null,statusReason:null}]);
 };
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}}),root=createRoot(document.querySelector("#history-test")!);
 await act(async()=>root.render(<QueryClientProvider client={client}><LegacyAppointmentHistoryPage/></QueryClientProvider>));
 await waitFor(()=>text().includes("Synthetic legacy history"),"Owner historical row absent");
 check(document.querySelector('a[href="/app/bookings"]')&&text().includes("read-only"),"native booking link/history notice missing");
 check(!Array.from(document.querySelectorAll("button")).some(b=>/edit|delete|cancel|sync|google|book appointment|save/i.test(b.textContent??"")),"legacy writer/provider affordance");
 wrong=true;
 await act(async()=>{await client.invalidateQueries({queryKey:["legacy-appointment-history"]});});
 await waitFor(()=>text().includes("Appointment history is unavailable"),"foreign row wasn't refused");
 check(!text().includes("FOREIGN RECORD")&&!text().includes("Synthetic legacy history"),"foreign or stale PI visible");
 const previous=historyCalls;
 co=B;role="member";check(AuthStorage.setToken(token(B)),"switch token");
 await act(async()=>{window.dispatchEvent(new Event("storage"));await client.invalidateQueries({queryKey:["/api/auth/companies"]});});
 await waitFor(()=>text().includes("Ask the company owner"),"staff scope not denied");
 check(!document.querySelector('a[href="/app/bookings"]')&&!text().includes("Synthetic legacy history")&&historyCalls===previous,"staff stale history/native manager link or read");
 check(requests.every(p=>p.startsWith("GET ")),"mutating request");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("LEGACY_APPOINTMENT_BROWSER_PASS"),e=>console.error("LEGACY_APPOINTMENT_BROWSER_FAIL:"+String(e)));
