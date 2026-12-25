// Synthetic, GET-only mounted navigation fixture. No native server, database,
// customer records, provider calls or lifecycle mutations are exercised here.
import {act, type ComponentType} from "react";
import {createRoot, type Root} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import CustomersPage from "@/pages/CustomersPage";
import BusinessBookingsPage from "@/pages/BusinessBookingsPage";
import BusinessQuotesPage from "@/pages/BusinessQuotesPage";
import BusinessJobsPage from "@/pages/BusinessJobsPage";
import BusinessInvoicesPage from "@/pages/BusinessInvoicesPage";
import {AuthStorage} from "@/lib/auth-storage";

const id=(n:number)=>`11111111-1111-4111-8111-${String(n).padStart(12,"0")}`;
const companyId=id(1),otherCompany=id(2),clientId=id(3),propertyId=id(4),bookingId=id(5),quoteId=id(6),jobId=id(7),invoiceId=id(8),serviceId=id(9),staffId=id(10),visitId=id(11);
const actorId="synthetic-lifecycle-owner",now="2030-01-01T00:00:00.000Z",end="2030-01-01T01:00:00.000Z";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const customer={id:clientId,companyId,name:"Synthetic lifecycle customer",email:null,phone:null,notes:null,properties:[{id:propertyId,companyId,clientId,name:"Synthetic site",address:"Synthetic address",city:null,state:null,zip:null,notes:null}],rebookingEnabled:false};
const quote={id:quoteId,companyId,clientId,propertyId,bookingId,bookingVersion:1,workOrderId:jobId,status:"approved",currency:"AUD",subtotalCents:10000,taxCents:0,totalCents:10000,serviceId,serviceName:"Synthetic cleaning",serviceVersion:1,durationMinutes:60,taxRateBps:0,sentAt:now,expiresAt:null,notes:null};
const job={id:jobId,companyId,clientId,propertyId,title:"Synthetic completed job",status:"completed",currency:"AUD",totalCents:10000,completedAt:end};
const invoice={id:invoiceId,companyId,quoteId,workOrderId:jobId,clientId,status:"draft",currency:"AUD",subtotalCents:10000,taxCents:0,totalCents:10000,paidCents:0,dueAt:null,issuedAt:null,paidAt:null};
const handoff={companyId,bookingId,status:"confirmed",version:1,startsAt:now,endsAt:end,staffUserId:staffId,serviceId,serviceVersion:1,priceCents:10000,currency:"AUD",contact:{name:customer.name,email:null,phone:null},binding:{clientId,propertyId,verifiedBy:actorId},latestQuote:{id:quoteId,bookingVersion:1,status:"approved",clientId,propertyId,workOrderId:jobId}};
const visit={id:visitId,companyId,workOrderId:jobId,assignedUserId:staffId,status:"completed",scheduledStart:now,scheduledEnd:end,arrivedAt:now,completedAt:end,techNotes:"Synthetic completion evidence"};
const staff={id:staffId,companyId,name:"Synthetic staff",role:"member"};
const base="/api/desk/business",clients="/api/desk/clients",quotePath=base+"/quotes/"+quoteId,jobPath=base+"/jobs/"+jobId,invoicePath=base+"/invoices/"+invoiceId;
const review={companyId,jobId,actorUserId:actorId,taskId:"job-completion",manualOnly:true,state:"not_configured",revision:null,version:null,jobStatus:"completed",planKey:"0".repeat(64),readiness:{state:"already_completed",blocker:null},summaryState:"verified",summary:null,invoice:{status:"existing"},notices:[],missingInvoice:null,graceMinutes:30,runPhase:null};
const map=new Map<string,unknown>([
 ["/api/auth/companies",{activeCompanyId:companyId,companies:[{id:companyId,name:"Synthetic business",role:"owner"}]}],
 [clients,{data:[customer]}],[clients+"/"+clientId,{data:customer}],
 ["/api/chatbot/bookings/calendars",{data:[{id:1,name:"Synthetic calendar",timezone:"Australia/Melbourne"}]}],
 [base+"/services",{data:[]}],[base+"/services?includeInactive=false",{data:[]}],[base+"/staff?search=&limit=100&offset=0",{data:[staff]}],
 [base+"/bookings/"+bookingId+"/handoff",{data:handoff}],
 [base+"/quotes",{data:[quote]}],[quotePath,{data:quote}],
 [base+"/jobs",{data:[job]}],[jobPath,{data:job}],
 [jobPath+"/visit-page?offset=0",{data:{companyId,jobId,jobStatus:"completed",total:1,offset:0,rows:[visit],actions:[],workload:{assignedVisits:0,unassignedVisits:0,assignedStaffCount:0,invalidIntervals:0,assignedScheduledMinutes:0,unassignedScheduledMinutes:0,totalScheduledMinutes:0}}}],
 [jobPath+"/completion-review",{data:review}],
 [base+"/invoices?limit=50&offset=0",{data:[invoice]}],[invoicePath,{data:invoice}],
 [base+"/payment-methods",{data:{companyId,methods:[]}}],
 [invoicePath+"/payments",{data:{invoiceId,companyId,currency:"AUD",totalCents:10000,paidCents:0,evidence:"recorded",receiptCount:0,receipts:[]}}],
 [invoicePath+"/payment-instructions",{data:{companyId,invoiceId,evidence:"not_issued",methods:[]}}],
]);
const reads:string[]=[], violations:string[]=[];
let foreignQuote=false;
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
async function wait(fn:()=>unknown,message:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(message);}
const bodyContains=(s:string)=>document.body.textContent?.includes(s);
const button=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()===label);
const link=(href:string)=>Array.from(document.querySelectorAll<HTMLAnchorElement>("a")).find(a=>a.getAttribute("href")===href);
const href=(path:string,ref:string,workspace=companyId,key="record")=>`${path}?${key}=${ref}&workspace=${workspace}`;
const pages=new Map<string,ComponentType>([["/app/customers",CustomersPage],["/app/bookings",BusinessBookingsPage],["/app/quotes",BusinessQuotesPage],["/app/jobs",BusinessJobsPage],["/app/invoices",BusinessInvoicesPage]]);
let root:Root|null=null,query:QueryClient|null=null;
async function mount(destination:string){
 const url=new URL(destination,"https://synthetic.invalid"),Page=pages.get(url.pathname);check(Page&&url.origin==="https://synthetic.invalid","unknown mounted destination");
 if(root)await act(async()=>root!.unmount());query?.clear();
 // Reuse this local file and fresh mount: component deep-link parsing is real;
 // full app router and native server routing are explicitly not exercised.
 window.history.replaceState({},"",window.location.pathname+url.search);
 query=new QueryClient({defaultOptions:{queries:{retry:false}}});root=createRoot(document.getElementById("journey-test")!);
 await act(async()=>root!.render(<QueryClientProvider client={query!}><Page/></QueryClientProvider>));
}
async function follow(expected:string){
 await wait(()=>!!link(expected),"Missing exact record link "+expected);
 const a=link(expected)!;let captured:string|null=null;
 a.addEventListener("click",event=>{event.preventDefault();captured=a.getAttribute("href");},{once:true});
 await act(async()=>{a.click();await delay(0);});check(captured===expected,"deep link changed at navigation");await mount(captured);
}
async function click(label:string){const b=button(label);check(b&&!b.disabled,"Unavailable " + label);await act(async()=>{b.click();await delay(0);});}
async function run(){
 check(window.location.protocol==="file:","fixture requires local file origin");
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"synthetic token could not be set");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 window.fetch=async(url,init)=>{
  const path=String(url),method=init?.method??"GET";
  if(method!=="GET"||!map.has(path)||init?.body!==undefined||new Headers(init?.headers).get("Authorization")!=="Bearer "+token){
   violations.push(method+" "+path);throw Error("Unexpected fixture request");
  }
  reads.push(path);
  return Response.json(foreignQuote&&path===quotePath?{data:{...quote,companyId:otherCompany}}:map.get(path));
 };
 await mount(href("/app/customers",clientId));
 await wait(()=>bodyContains("Synthetic lifecycle customer")&&bodyContains("Synthetic address"),"exact customer/property not mounted");
 // Enter the existing bookings screen as an owner; customer has no direct booking link.
 await mount("/app/bookings");
 await wait(()=>!!button("Find exact booking"),"exact booking lookup not mounted");
 const input=Array.from(document.querySelectorAll("label")).find(l=>l.textContent?.startsWith("Booking reference"))?.querySelector<HTMLInputElement>("input");check(input,"booking ref input missing");
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;check(setter,"native setter missing");
 await act(async()=>{setter.call(input,bookingId);input.dispatchEvent(new Event("input",{bubbles:true}));await delay(0);});
 const consent=Array.from(document.querySelectorAll("label")).find(l=>l.textContent?.includes("authorised to review this booking"))?.querySelector<HTMLInputElement>('input[type="checkbox"]');check(consent&&!consent.disabled,"booking review acknowledgement missing");
 await act(async()=>{consent.click();await delay(0);});await click("Find exact booking");
 await wait(()=>!!button("Customer and quote handoff"),"exact booking handoff control missing");
 await click("Customer and quote handoff");
 await wait(()=>bodyContains("Linked quote")&&bodyContains("Synthetic address")&&!!link(href("/app/customers",clientId)),"canonical booking/customer/quote binding not mounted");
 await follow(href("/app/quotes",quoteId));
 await wait(()=>bodyContains("Synthetic address")&&bodyContains("Linked work order")&&bodyContains(quoteId),"exact quote details missing");
 await follow(href("/app/jobs",jobId));
 await wait(()=>bodyContains("Synthetic completed job")&&bodyContains("Synthetic completion evidence")&&bodyContains("Synthetic address"),"linked job/visit review missing");
 // Return to the previously verified quote; the job has no direct invoice link.
 await mount(href("/app/quotes",quoteId));
 await follow(href("/app/invoices",quoteId,companyId,"quote"));
 await wait(()=>button("Open existing invoice")&&!button("Open existing invoice")?.disabled,"linked invoice lookup not mounted");
 await click("Open existing invoice");
 await wait(()=>bodyContains("Invoice details")&&bodyContains(invoiceId)&&bodyContains("Synthetic lifecycle customer")&&bodyContains("No payments recorded."),"exact existing draft invoice review missing");
 check(link(href("/app/jobs",jobId))&&link(href("/app/quotes",quoteId))&&link(href("/app/customers",clientId)),"reverse canonical links changed");
 // A wrong workspace navigation hint must not open an exact quote or issue a detail read.
 const before=reads.filter(p=>p===quotePath).length;
 await mount(href("/app/quotes",quoteId,otherCompany));
 await wait(()=>bodyContains("Saved quotes")&&bodyContains("Synthetic cleaning"),"current scoped list did not load");
 check(reads.filter(p=>p===quotePath).length===before&&!link(href("/app/jobs",jobId)),"foreign workspace hint opened exact quote");
 // A bad exact response remains neutral; it must not expose a job or invoice link.
 foreignQuote=true;await mount(href("/app/quotes",quoteId));
 await wait(()=>bodyContains("Company changed. Reload the workspace."),"foreign exact quote response was not refused");
 check(!link(href("/app/jobs",jobId))&&!link(href("/app/invoices",quoteId,companyId,"quote")),"foreign quote exposed linked actions");
 check(violations.length===0,"Unexpected request: "+violations.join(", "));
 for(const p of [clients+"/"+clientId,base+"/bookings/"+bookingId+"/handoff",quotePath,jobPath,invoicePath])check(reads.includes(p),"missing exact read "+p);
 await act(async()=>root!.unmount());query?.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("NATIVE_LIFECYCLE_READ_BROWSER_PASS"),error=>console.error("NATIVE_LIFECYCLE_READ_BROWSER_FAIL: "+String(error)+"; requests="+violations.join(",")));
