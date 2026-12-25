import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import BusinessQuotesPage from "@/pages/BusinessQuotesPage";
import {AuthStorage} from "@/lib/auth-storage";
const companyId="11111111-1111-4111-8111-111111111111",actorId="synthetic-owner",clientId="22222222-2222-4222-8222-222222222222",serviceId="33333333-3333-4333-8333-333333333333";
const staleId="44444444-4444-4444-8444-444444444444",freshId="55555555-5555-4555-8555-555555555555",legacyId="66666666-6666-4666-8666-666666666666",jobId="77777777-7777-4777-8777-777777777777";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const quoteBase={companyId,clientId,propertyId:null,workOrderId:null as string|null,status:"approved",currency:"AUD",subtotalCents:10000,taxCents:0,totalCents:10000,serviceId,serviceVersion:1,durationMinutes:60,taxRateBps:0,sentAt:null,expiresAt:null,notes:null};
const rows=[{...quoteBase,id:staleId,bookingId:"booking-1",bookingVersion:1,serviceName:"Old booking quote"},{...quoteBase,id:freshId,bookingId:"booking-1",bookingVersion:2,serviceName:"Current booking quote"},{...quoteBase,id:legacyId,bookingId:null,bookingVersion:null,serviceName:"Legacy quote"}];
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
async function wait(fn:()=>unknown,message:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(message);}
const button=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(el=>el.textContent?.trim()===label);
async function select(id:string){const el=Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find(b=>b.textContent?.includes(id));check(el,"saved quote missing");await act(async()=>{el.click();await delay(0);});}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"fixture token storage unavailable");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 const posts:string[]=[];const prefix="/api/desk/business/quotes";
 window.fetch=async(url,init)=>{
  const path=String(url),method=init?.method??"GET";check(path.startsWith("/api/"),"unexpected remote request");check(new Headers(init?.headers).get("Authorization")==="Bearer "+token,"wrong actor/company bearer");
  if(method==="GET"){
   if(path==="/api/auth/companies")return Response.json({activeCompanyId:companyId,companies:[{id:companyId,role:"owner"}]});
   if(path===prefix)return Response.json({data:rows});
   if(path==="/api/desk/clients"||path.startsWith("/api/desk/business/services"))return Response.json({data:[]});
   if(path==="/api/desk/clients/"+clientId)return Response.json({data:{id:clientId,companyId,name:"Synthetic customer",email:null,phone:null,notes:null}});
   const q=rows.find(row=>path===prefix+"/"+row.id||path===prefix+"/"+row.id+"/reissue");
   if(q&&path.endsWith("/reissue"))return Response.json({data:{quoteId:q.id,companyId,bookingId:q.bookingId,bookingVersion:2,bookingStatus:"confirmed",startsAt:"2030-01-01T00:00:00Z",endsAt:"2030-01-01T01:00:00Z",priceCents:10000,currency:"AUD",latestQuoteId:freshId,eligible:false}});
   if(q)return Response.json({data:q});
  }
  if(method==="POST"&&path.endsWith("/job")){posts.push(path);if(path!==prefix+"/"+freshId+"/job")return Response.json({error:"synthetic stale refusal"},{status:409});check(JSON.stringify(JSON.parse(String(init?.body)))===JSON.stringify({title:"Current booking quote"}),"unexpected job payload");rows[1].workOrderId=jobId;return Response.json({data:{id:jobId,created:true}});}
  throw Error("unexpected fixture route "+path);
 };
 const root=createRoot(document.getElementById("quote-test")!),client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 await act(async()=>root.render(<QueryClientProvider client={client}><BusinessQuotesPage/></QueryClientProvider>));
 await wait(()=>document.body.textContent?.includes("Old booking quote"),"quote list missing");
 await select(staleId);await wait(()=>document.body.textContent?.includes("Booking version 1 · Current 2")&&button("Create linked job")?.disabled,"stale quote not rejected");
 const staleForm=button("Create linked job")?.closest("form");check(staleForm,"stale form missing");
 // Direct submit event deliberately bypasses the disabled button but not the handler's review guard.
 await act(async()=>{staleForm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await delay(30);});check(posts.length===0,"stale form attempted job mutation");
 await select(legacyId);await wait(()=>button("Create linked job")&&!button("Create linked job")?.disabled,"legacy non-booking quote lost eligibility");check(posts.length===0,"legacy selection wrote a record");
 await select(freshId);await wait(()=>document.body.textContent?.includes("Booking version 2 · Current 2")&&!button("Create linked job")?.disabled&&button("Create linked job"),"fresh reviewed quote not ready");
 const enabled=button("Create linked job");check(enabled&&!enabled.disabled,"fresh job action missing");await act(async()=>{enabled.click();await delay(0);});
 await wait(()=>document.querySelector('a[href="/app/jobs?record='+jobId+'&workspace='+companyId+'"]'),"linked job receipt did not render");check(posts.length===1&&posts[0]===prefix+"/"+freshId+"/job","unexpected job write count");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("QUOTE_REVIEW_BROWSER_PASS"),error=>console.error("QUOTE_REVIEW_BROWSER_FAIL: "+String(error)));
