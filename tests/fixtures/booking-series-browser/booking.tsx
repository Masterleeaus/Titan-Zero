import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import BusinessBookingsPage from "@/pages/BusinessBookingsPage";
import { AuthStorage } from "@/lib/auth-storage";

const companyId="11111111-1111-4111-8111-111111111111",actor="synthetic-owner";
const serviceId="22222222-2222-4222-8222-222222222222",staffId="33333333-3333-4333-8333-333333333333";
const seriesId="44444444-4444-4444-8444-444444444444";
const timezone="UTC"; // Browser receipt fixture remains deterministic year-round; unit/PG cases cover Melbourne DST.
const token=`test.${btoa(JSON.stringify({companyId,userId:actor,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")}.fixture`;
let attempts=0,cancels=0;
let originalRequest="",originalKey="";
type Row={id:string;calendarId:number;startsAt:string;endsAt:string;status:"confirmed"|"cancelled";version:number;staffUserId:string;serviceId:string;serviceVersion:number;priceCents:number;currency:string;seriesId:string;seriesIndex:number};
let appointments:Row[]=[],slot={start:"",end:""};
function check(value:unknown,label:string):asserts value{if(!value)throw new Error(label);}
function labelField<T extends HTMLElement>(label:string,kind:string):T {
 const field=Array.from(document.querySelectorAll("label")).find(el=>el.textContent?.trim().startsWith(label))?.querySelector<T>(kind);
 check(field,`Missing ${label}`);return field;
}
const button=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()===label);
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function wait(predicate:()=>unknown,label:string){
 for(let i=0;i<100;i++){if(predicate())return;await act(async()=>{await delay(30);});}throw new Error(label);
}
async function change(el:HTMLInputElement|HTMLSelectElement,value:string){
 const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")?.set;
 check(setter,"missing native setter");
 await act(async()=>{setter.call(el,value);el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));await delay(0);});
}
async function click(label:string){
 const el=button(label);check(el&&!el.disabled,`Unavailable control: ${label}`);
 await act(async()=>{el.click();await delay(0);});
}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"could not set scoped synthetic token");
 AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 window.fetch=async(url,init)=>{
   const path=String(url), method=init?.method??"GET", parsed=new URL(path,"https://example.test");
   check(path.startsWith("/api/"),"unexpected remote fetch");
   check(new Headers(init?.headers).get("Authorization")===`Bearer ${token}`,"actor/company pin missing");
   if(method==="GET"){
     if(path==="/api/auth/companies")return Response.json({activeCompanyId:companyId,companies:[{id:companyId,role:"owner"}]});
     if(path.endsWith("/calendars"))return Response.json({data:[{id:1,name:"Calendar A",timezone}]});
     if(path.includes("/business/services?"))return Response.json({data:[{id:serviceId,companyId,name:"Synthetic cleaning",description:null,pricingMode:"fixed",rateCents:12000,currency:"AUD",durationMinutes:60,active:true,version:1}]});
     if(path.includes("/business/staff?"))return Response.json({data:[{id:staffId,companyId,name:"Synthetic staff",role:"member"}]});
     if(path.endsWith("/settings"))return Response.json({data:{id:1,name:"Calendar A",timezone,availability:null,bufferMinutes:0,minNoticeMinutes:0,slotIntervalMinutes:null,version:1,updatedAt:new Date().toISOString()}});
     if(path.endsWith("/hours"))return Response.json({data:null});
     if(path.includes("/time-off?"))return Response.json({data:[]});
     if(path.includes("/availability?")){
       const from=parsed.searchParams.get("from")!,to=parsed.searchParams.get("to")!;
       slot={start:new Date(Date.parse(from)+36*3600_000).toISOString(),end:new Date(Date.parse(from)+37*3600_000).toISOString()};
       return Response.json({calendarId:1,timezone,durationMinutes:60,from,to,slots:appointments.length?[]:[slot]});
     }
     if(path.includes("/bookings/bookings?"))return Response.json({data:appointments.slice(0,1)});
     if(path.endsWith("/series/"+seriesId))return Response.json({seriesId,appointments});
   }
   check(method==="POST"&&typeof init?.body==="string",`Unexpected fixture path ${path}`);
   const body=JSON.parse(init.body);
   check(!("companyId" in body),"client sent tenant override");
   if(path.endsWith("/series")){
     attempts++;
     check(body.calendarId===1&&body.staffUserId===staffId&&body.serviceId===serviceId&&body.startsAt===slot.start&&body.endsAt===slot.end,"series changed first slot");
     check(body.repeatEvery==="week"&&body.repeatCount===3,"wrong repeat selection");
     check(body.metadata.customer_name==="Synthetic customer"&&body.metadata.customer_email==="synthetic@example.test","contact not confirmed");
     const key=new Headers(init.headers).get("Idempotency-Key");check(key,"missing retry key");
     if(attempts===1){
       originalRequest=init.body;originalKey=key;
       appointments=Array.from({length:3},(_,i)=>({id:"synthetic-visit-"+i,calendarId:1,startsAt:new Date(Date.parse(slot.start)+i*7*86400000).toISOString(),endsAt:new Date(Date.parse(slot.end)+i*7*86400000).toISOString(),status:"confirmed",version:1,staffUserId:staffId,serviceId,serviceVersion:1,priceCents:12000,currency:"AUD",seriesId,seriesIndex:i+1}));
       return Response.json({error:"Simulated lost response after commit"},{status:503});
     }
     check(attempts===2&&originalKey===key&&originalRequest===init.body,"retry changed key or bytes");
     return Response.json({seriesId,appointments},{status:201});
   }
   if(path.endsWith("/series/"+seriesId+"/cancel")){
     cancels++;
     check(body.fromVisit===2&&body.expectedVisits.length===2&&body.expectedVisits[0].id===appointments[1].id&&body.expectedVisits[1].id===appointments[2].id&&body.expectedVisits.every((row:{version:number})=>row.version===1),"cancel did not bind exact reviewed future visits");
     appointments=appointments.map(row=>row.seriesIndex>=2?{...row,status:"cancelled",version:2}:row);
     return Response.json({seriesId,appointments});
   }
   throw new Error(`Unexpected fixture path ${path}`);
 };
 const root=createRoot(document.getElementById("booking-test")!);
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 await act(async()=>root.render(<QueryClientProvider client={client}><BusinessBookingsPage/></QueryClientProvider>));
 await wait(()=>button("Find available slots")&&document.querySelectorAll("select option").length>5,"booking workspace did not load");
 await change(labelField<HTMLSelectElement>("Calendar","select"),"1");
 await change(labelField<HTMLSelectElement>("Service","select"),serviceId);
 await change(labelField<HTMLSelectElement>("Staff","select"),staffId);
 await wait(()=>!button("Find available slots")?.disabled,"selection rejected");
 await click("Find available slots");
 await wait(()=>button("Confirm booking"),"slot form did not mount");
 await change(labelField<HTMLSelectElement>("Available slot","select"),slot.start);
 await change(labelField<HTMLInputElement>("Customer name","input"),"Synthetic customer");
 await change(labelField<HTMLInputElement>("Email","input"),"synthetic@example.test");
 await change(labelField<HTMLSelectElement>("Repeat","select"),"week");
 await change(labelField<HTMLInputElement>("Number of visits","input"),"3");
 await click("Confirm 3 repeat bookings");
 await wait(()=>button("Retry same request")&&!button("Retry same request")?.disabled,"uncertain series did not retain retry");
 check(attempts===1&&appointments.length===3,"unexpected first write count");
 await click("Retry same request");
 await wait(()=>document.body.textContent?.includes("3 repeat bookings confirmed."),"verified series receipt not shown");
 await wait(()=>button("Confirm cancellation of 3 future visits"),"canonical series did not mount");
 await change(labelField<HTMLSelectElement>("Cancel future visits from","select"),"2");
 await click("Confirm cancellation of 2 future visits");
 await wait(()=>document.body.textContent?.includes("2 future visits cancelled."),"cancellation receipt not shown");
 check(Number(attempts)===2&&Number(cancels)===1&&appointments[0].status==="confirmed"&&appointments.slice(1).every(row=>row.status==="cancelled"),"unexpected writes or cancellation outcome");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("BOOKING_SERIES_BROWSER_PASS"),(error:unknown)=>console.error(`BOOKING_SERIES_BROWSER_FAIL: ${error instanceof Error?error.message:String(error)}`));
