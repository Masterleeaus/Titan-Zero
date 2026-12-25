import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {BookingReferenceHandoff} from "@/components/business/BookingReferenceHandoff";
import {AuthStorage} from "@/lib/auth-storage";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const companyId=id(1),bookingId=id(2),clientId=id(3),propertyId=id(4),serviceId=id(5),staffUserId=id(6),actorId="synthetic-owner";
const view={companyId,bookingId,status:"confirmed" as const,version:2,startsAt:"2027-01-02T00:00:00.000Z",endsAt:"2027-01-02T01:30:00.000Z",staffUserId,serviceId,serviceVersion:4,priceCents:15000,currency:"AUD",contact:{name:"Synthetic visitor",email:"visitor@example.test",phone:null},binding:null as null|{clientId:string;propertyId:string;verifiedBy:string},latestQuote:null as null|{id:string;bookingVersion:number;status:"draft";clientId:string;propertyId:string;workOrderId:null}};
const contact={id:clientId,companyId,name:"Synthetic visitor",email:"visitor@example.test",phone:null};
const token=`test.${btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")}.fixture`;
function check(v:unknown,label:string):asserts v{if(!v)throw Error(label);}
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const button=(label:string)=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent?.trim()===label);
async function wait(predicate:()=>unknown,label:string){for(let i=0;i<100;i++){if(predicate())return;await act(async()=>{await delay(30);});}throw Error(label);}
function labelField<T extends HTMLElement>(label:string,kind:string):T{const f=Array.from(document.querySelectorAll("label")).find(l=>l.textContent?.trim().startsWith(label))?.querySelector<T>(kind);check(f,label);return f;}
async function change(el:HTMLInputElement|HTMLSelectElement,value:string){const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")?.set;check(setter,"setter");await act(async()=>{setter.call(el,value);el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));await delay(0);});}
async function click(label:string){const b=button(label);check(b&&!b.disabled,`Unavailable ${label}`);await act(async()=>{b.click();await delay(0);});}
async function run(loseQuoteResponse=false){view.binding=null;view.latestQuote=null;Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});check(AuthStorage.setToken(token),"token");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();let binds=0,quotes=0,lookups=0,failedRefreshes=0,quoteAttempts=0;
window.fetch=async(url,init)=>{const path=String(url),method=init?.method??"GET";check(path.startsWith("/api/"),"unexpected remote call");check(new Headers(init?.headers).get("Authorization")===`Bearer ${token}`,"scope missing");
if(method==="GET"){if(path.endsWith("/handoff")){lookups++; if(path.includes(id(99)))return Response.json({data:{...view,bookingId:id(99),companyId:id(98)}}); check(path.includes(bookingId),"unexpected reference"); if(loseQuoteResponse&&quotes===1&&failedRefreshes===0){failedRefreshes++;throw new TypeError("Synthetic handoff refresh lost");} return Response.json({data:view});}if(path.includes("/clients?"))return Response.json({data:[contact]});if(path.endsWith(clientId))return Response.json({data:{...contact,properties:[{id:propertyId,companyId,clientId,name:"Home",address:"Synthetic street"}]}});}
check(method==="POST"&&typeof init?.body==="string",`Unexpected request ${path}`);const body=JSON.parse(init.body);check(!("companyId" in body),"tenant override");
if(path.endsWith("/customer-binding")){check(!binds&&body.verified&&body.expectedVersion===2&&body.clientId===clientId&&body.propertyId===propertyId,"wrong binding");binds++;view.binding={clientId,propertyId,verifiedBy:actorId};return Response.json({data:{created:true,companyId,bookingId,bookingVersion:2,...view.binding}});}
if(path.endsWith("/quote")){quoteAttempts++;check(binds===1&&!quotes&&body.taxRateBps===1000&&body.expectedVersion===2,"wrong draft");quotes++;view.latestQuote={id:id(7),bookingVersion:2,status:"draft",clientId,propertyId,workOrderId:null};if(loseQuoteResponse)throw new TypeError("Synthetic committed quote reply lost");return Response.json({data:{created:true,quote:{...view.latestQuote,companyId,bookingId,serviceId,serviceVersion:4,bookingStartsAt:view.startsAt,bookingEndsAt:view.endsAt,bookingStaffUserId:staffUserId,durationMinutes:90,currency:"AUD",subtotalCents:15000,taxCents:1500,totalCents:16500,taxRateBps:1000,notes:body.notes,expiresAt:null}}});}throw Error(path);};
const root=createRoot(document.getElementById("booking-test")!);const query=new QueryClient({defaultOptions:{queries:{retry:false}}});await act(async()=>root.render(<QueryClientProvider client={query}><BookingReferenceHandoff companyId={companyId} actorId={actorId} disabled={false}/></QueryClientProvider>));await change(labelField<HTMLInputElement>("Booking reference","input"),id(99));check(lookups===0&&button("Find exact booking")?.disabled,"reference lookup happened without consent"); await act(async()=>{document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();await delay(0);});await click("Find exact booking");await wait(()=>document.body.textContent?.includes("No booking could be verified"),"foreign company reference not denied");check(!button("Customer and quote handoff"),"foreign handoff leaked");await change(labelField<HTMLInputElement>("Booking reference","input"),bookingId);check(button("Find exact booking")?.disabled,"consent carried to changed reference");await act(async()=>{document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();await delay(0);});await click("Find exact booking");await wait(()=>button("Customer and quote handoff"),"verified reference unavailable");await click("Customer and quote handoff");await wait(()=>document.querySelector('input[placeholder="Name, email or phone"]'),"handoff not loaded");await change(labelField<HTMLInputElement>("Find CRM customer","input"),"visitor");await wait(()=>Array.from(document.querySelectorAll("option")).some(o=>o.value===clientId),"customer results");await change(labelField<HTMLSelectElement>("Customer","select"),clientId);await wait(()=>Array.from(document.querySelectorAll("option")).some(o=>o.value===propertyId),"property result");await change(labelField<HTMLSelectElement>("Service property","select"),propertyId);check(button("Confirm customer binding")?.disabled,"verification not required");await act(async()=>{Array.from(document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).at(-1)!.click();await delay(0);});await click("Confirm customer binding");await wait(()=>button("Create linked draft quote")&&!button("Create linked draft quote")?.disabled,"draft unavailable");await change(labelField<HTMLInputElement>("Tax percentage","input"),"10");await click("Create linked draft quote");
if(loseQuoteResponse){
 await wait(()=>document.body.textContent?.includes("Booking handoff could not be refreshed."),"lost response and refresh failure not surfaced");
 check(failedRefreshes===1&&binds===1&&quotes===1&&quoteAttempts===1,"unexpected loss scenario mutation");
 await act(async()=>root.unmount());query.clear();
 // A fresh root and QueryClient stand in for reload/reopen; the mock server retains its committed draft.
 const reopened=createRoot(document.getElementById("booking-test")!);
 const freshQuery=new QueryClient({defaultOptions:{queries:{retry:false}}});
 await act(async()=>reopened.render(<QueryClientProvider client={freshQuery}><BookingReferenceHandoff companyId={companyId} actorId={actorId} disabled={false}/></QueryClientProvider>));
 const beforeLookup=lookups;
 await change(labelField<HTMLInputElement>("Booking reference","input"),bookingId);
 check(lookups===beforeLookup&&button("Find exact booking")?.disabled,"reopen carried old review consent");
 await act(async()=>{document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();await delay(0);});
 await click("Find exact booking");await wait(()=>button("Customer and quote handoff"),"reopened reference unavailable");
 await click("Customer and quote handoff");
 await wait(()=>document.body.textContent?.includes("Linked quote · draft"),"committed draft not reconciled on reopen");
 const quoteLink=Array.from(document.querySelectorAll("a")).find(a=>a.textContent?.trim()==="Open exact linked quote");
 check(quoteLink?.getAttribute("href")===('/app/quotes?'+new URLSearchParams({record:id(7),workspace:companyId})),"wrong reconciled draft link");
 check(!button("Create linked draft quote")&&binds===1&&quotes===1&&quoteAttempts===1,"reopen offered or issued duplicate creation");
 await act(async()=>reopened.unmount());freshQuery.clear();
}else{
 await wait(()=>document.body.textContent?.includes("Linked quote · draft"),"linked quote not mounted");
 check(binds===1&&quotes===1&&quoteAttempts===1,"unexpected mutation");await act(async()=>root.unmount());query.clear();
}
AuthStorage.clearAuth();}
void run().then(()=>run(true)).then(()=>console.log("BOOKING_HANDOFF_BROWSER_PASS"),(e)=>console.error(`BOOKING_HANDOFF_BROWSER_FAIL: ${String(e)}`));
