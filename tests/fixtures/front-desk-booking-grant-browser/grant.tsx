import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BookingSitePermission, PaidSitePermissions } from "@/components/settings/FrontDeskConnections";
import { AuthStorage } from "@/lib/auth-storage";
import { frontDeskLaunchOffers, frontDeskPlans } from "@/lib/front-desk-links";
import { UpgradePlansContent } from "@/pages/Upgrade";

const companyId="11111111-1111-4111-8111-111111111111",actorId="synthetic-owner",id="22222222-2222-4222-8222-222222222222";
const pairedAt="2026-12-23T00:00:00.000Z",revision="1797984000.000000:none";
const connection={id,label:"Synthetic site",status:"active" as const,siteId:"fixture",createdAt:pairedAt,pairedAt,lastUsedAt:null,pairingExpiresAt:null};
const path=`/api/front-desk/connections/${id}/booking-grant`;
const token=`test.${btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")}.fixture`;
let grant={allowed:false,revision,pairedAt,companyId,connectionId:id,actorId};
let writes=0;
function check(value:unknown,label:string):asserts value{if(!value)throw new Error(label);}
const button=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(el=>el.textContent?.trim()===label);
const waitMs=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function wait(predicate:()=>unknown,label:string){
 for(let i=0;i<120;i++){if(predicate())return;await act(async()=>{await waitMs(25);});}
 throw new Error(label);
}
async function click(label:string){
 const el=button(label);check(el&&!el.disabled,`Unavailable ${label}`);await act(async()=>{el.click();await waitMs(0);});
}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"could not set synthetic owner token");
 AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 window.fetch=async(url,init)=>{
  check(url===path&&new Headers(init?.headers).get("Authorization")===`Bearer ${token}`,"Unexpected or unpinned request");
  if(init?.method==="GET") return Response.json({grant});
  check(init?.method==="PUT"&&typeof init.body==="string","Only explicit grant edits permitted");
  const change=JSON.parse(init.body);check(Object.keys(change).length===2&&change.revision===grant.revision,"Grant request did not bind exact revision");
  writes++;
  grant={...grant,allowed:change.allowed,revision:`1797984000.000000:179798400${writes}.000000`};
  // Simulate an invalid success receipt after the first durable write; canonical GET still reveals actual state.
  return Response.json({grant:writes===1?{...grant,allowed:false}:grant});
 };
 const container=document.getElementById("grant-test");check(container,"missing fixture mount");
 const root=createRoot(container),queryClient=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
 const oldCatalogue=[{features:{titan_zero_commercial:{catalogue_version:"2026-12-19",tier:"assistant",funding:"managed",origin:"native",currency:"AUD"}},monthlyPrice:"79"}];
 queryClient.setQueryData(["/api/plans"],oldCatalogue);
 const cached=queryClient.getQueryData<typeof oldCatalogue>(["/api/plans"]);check(cached&&frontDeskPlans(cached).length===1&&frontDeskLaunchOffers(cached).length===0,"Unapproved old cached paid catalogue exposed a Front Desk offer");
 await act(async()=>root.render(<QueryClientProvider client={queryClient}><BookingSitePermission connection={connection} scope={{companyId,actorId}}/></QueryClientProvider>));
 await wait(()=>button("Review booking permission"),"Default-deny permission card missing");
 check(writes===0,"Grant auto-activated on mount");
 await click("Review booking permission");
 check(writes===0&&button("Save permission"),"Review prompted an automatic write");
 await click("Save permission");
 await wait(()=>document.body.textContent?.includes("Booking permission could not be confirmed"),"Malformed success receipt did not remain uncertain");
 await wait(()=>button("Save permission")?.disabled&&document.body.textContent?.includes("Permission changed"),"Stale draft not blocked after canonical refresh");
 check(!document.body.textContent?.includes("Booking permission saved."),"Incorrect receipt claimed success");
 await click("Cancel");await wait(()=>button("Review removal")?.disabled,"Uncertain receipt permitted a new write without explicit reload");
 await click("Reload permission");await wait(()=>button("Review removal")&&!button("Review removal")?.disabled,"Canonical permission refresh not visible");
 await click("Review removal");await click("Save permission");
 await wait(()=>document.body.textContent?.includes("Booking permission saved."),"Verified grant removal receipt not confirmed");
 check(Number(writes)===2&&grant.allowed===false&&button("Review booking permission"),"Unexpected grant writes");
 // Existing paid permission controls use the exact native response envelope. No live grant is involved.
 await act(async()=>root.render(null));queryClient.clear();
 const paidPath=`/api/front-desk/connections/${id}/paid-grant`;
 let paid={assistant:false,team:false,revision,pairedAt};let badRead=true,paidWrites=0;
 window.fetch=async(url,init)=>{
  check(url===paidPath&&new Headers(init?.headers).get("Authorization")===`Bearer ${token}`,"Unexpected paid permission request");
  const envelope=()=>({grant:paid,companyId,actorId,connectionId:id});
  if(init?.method==="GET")return Response.json({...envelope(),actorId:badRead?"foreign-actor":actorId});
  check(init?.method==="PUT"&&typeof init.body==="string","Only explicit paid permission edits permitted");
  const change=JSON.parse(init.body);check(Object.keys(change).length===3&&change.revision===paid.revision,"Paid request did not bind exact revision");paidWrites++;
  paid={...paid,assistant:change.assistant,team:change.team,revision:`1797984000.000000:179798400${paidWrites}.000000`};
  return Response.json({...envelope(),connectionId:paidWrites===1?companyId:id});
 };
 await act(async()=>root.render(<QueryClientProvider client={queryClient}><PaidSitePermissions connection={connection} scope={{companyId,actorId}}/></QueryClientProvider>));
 await wait(()=>button("Reload site permissions"),"Foreign paid read not refused");check(!document.querySelector('input[type=checkbox]')&&paidWrites===0,"Foreign paid receipt displayed controls");
 badRead=false;await click("Reload site permissions");await wait(()=>document.querySelector<HTMLInputElement>('input[type=checkbox]')&&!document.querySelector<HTMLInputElement>('input[type=checkbox]')?.disabled,"Paid permissions not reloaded");
 const toggle=async()=>{const el=document.querySelector<HTMLInputElement>('input[type=checkbox]');check(el&&!el.disabled,"Paid permission toggle blocked");await act(async()=>{el.click();await waitMs(0);});};
 await toggle();await wait(()=>document.body.textContent?.includes("Site permission save could not be confirmed"),"Foreign paid save receipt not refused");
 await wait(()=>document.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked&&document.querySelector<HTMLInputElement>('input[type=checkbox]')?.disabled,"Uncertain paid save not blocked after authoritative read");
 check(!document.body.textContent?.includes("Site permissions saved."),"Foreign receipt falsely claimed success");await click("Reload site permissions");await wait(()=>!document.querySelector<HTMLInputElement>('input[type=checkbox]')?.disabled,"Explicit paid reload unavailable");
 await toggle();await wait(()=>document.body.textContent?.includes("Site permissions saved."),"Exact paid receipt not confirmed");check(Number(paidWrites)===2&&!paid.assistant&&!paid.team,"Unexpected paid writes");
 // The two mounted native discovery modes must ignore stale cached offers and enabled provider settings.
 await act(async()=>root.render(null));queryClient.clear();
 queryClient.setQueryData(["/api/plans"],[...oldCatalogue,{name:"Free",monthlyPrice:"0",razorpayMonthlyPrice:"99"}]);
 queryClient.setQueryData(["/api/settings/payment-gateway"],{razorpayEnabled:true,stripeEnabled:true,razorpayCurrency:"INR"});
 let networkAttempts=0,scriptAttempts=0;
 window.fetch=async()=>{networkAttempts++;throw Error("Held discovery cannot make a request");};
 const append=Node.prototype.appendChild;
 Node.prototype.appendChild=function<T extends Node>(node:T):T{if(node instanceof HTMLScriptElement&&/^https?:/.test(node.src)){scriptAttempts++;return node;}return append.call(this,node) as T;};
 const showDiscovery=async(search:string)=>{
  const loc=new URL(window.location.href);loc.search=search;window.history.replaceState(null,"",loc.href);
  await act(async()=>root.render(<QueryClientProvider client={queryClient}><UpgradePlansContent/></QueryClientProvider>));
  await wait(()=>document.querySelector('[data-testid="subscription-discovery-held"]'),"Held discovery did not mount");
  const body=container.textContent??"";
  check(body.includes("New subscriptions and plan changes are paused")&&body.includes("Existing subscriptions")&&document.querySelector('[data-testid="link-front-desk-connect"]'),"Held discovery lacks existing billing or Free pairing");
  check(!body.includes("79")&&!body.includes("99")&&!document.querySelector('[data-testid^="card-plan-"]')&&!document.querySelector('[data-testid="button-proceed-payment"]'),"Stale offer or checkout control exposed");
  check(networkAttempts===0&&scriptAttempts===0,"Passive discovery attempted network or provider SDK");
 };
 try{
  await showDiscovery("");check(!document.querySelector('[data-testid="front-desk-trial-note"]'),"Unexpected trial prompt");
  await act(async()=>root.render(null));await showDiscovery("?for=front-desk&trial=1&plan=assistant");
  check(document.querySelector('[data-testid="front-desk-trial-note"]')?.textContent?.includes("Trials are not open"),"Held trial note missing");
  check(queryClient.getQueryData(["/api/plans"])!==undefined,"Fixture cache unexpectedly removed");
 }finally{Node.prototype.appendChild=append;}
 await act(async()=>root.unmount());queryClient.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("BOOKING_GRANT_BROWSER_PASS"),(error:unknown)=>console.error(`BOOKING_GRANT_BROWSER_FAIL: ${error instanceof Error?error.message:String(error)}`));
