import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import BusinessBookingsPage from "@/pages/BusinessBookingsPage";
import { AuthStorage } from "@/lib/auth-storage";

const companyId="11111111-1111-4111-8111-111111111111",actor="synthetic-owner";
const serviceId="22222222-2222-4222-8222-222222222222",staffId="33333333-3333-4333-8333-333333333333";
const holdIds=["44444444-4444-4444-8444-444444444444","55555555-5555-4555-8555-555555555555"];
const bookingId="66666666-6666-4666-8666-666666666666";
const timezone="Australia/Melbourne";
const token=`test.${btoa(JSON.stringify({companyId,userId:actor,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")}.fixture`;
let holdCount=0,releaseCount=0,bookingCount=0,serviceVersion=1,serviceDuration=60;
let movePhase=false,moveCount=0; const movedBookingId="77777777-7777-4777-8777-777777777777";
let liveHold:Record<string,unknown>|null=null,booked:Record<string,unknown>|null=null,slot={start:"",end:""};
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
async function search(){
 await click("Find available slots");
 await wait(()=>button("Reserve slot for 10 minutes"),"slots not mounted");
 await change(labelField<HTMLSelectElement>("Available slot","select"),slot.start);
}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"could not set scoped synthetic token");
 AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 window.fetch=async(url,init)=>{
   const path=String(url), method=init?.method??"GET", parsed=new URL(path,"https://example.test");
   check(path.startsWith("/api/"),"unexpected remote fetch");
   check(new Headers(init?.headers).get("Authorization")===`Bearer ${token}`,"actor/company pin missing from request");
   if(method==="GET"){
     if(path==="/api/auth/companies")return Response.json({activeCompanyId:companyId,companies:[{id:companyId,role:"owner"}]});
     if(path.endsWith("/calendars"))return Response.json({data:[{id:1,name:"Calendar A",timezone}]});
     if(path.includes("/business/services?"))return Response.json({data:[{id:serviceId,companyId,name:"Synthetic cleaning",description:null,pricingMode:movePhase?"fixed":"hourly",rateCents:12000,currency:"AUD",durationMinutes:serviceDuration,active:true,version:serviceVersion}]});
     if(path.includes("/business/staff?"))return Response.json({data:[{id:staffId,companyId,name:"Synthetic staff",role:"member"}]});
     if(path.endsWith("/settings"))return Response.json({data:{id:1,name:"Calendar A",timezone,availability:null,bufferMinutes:0,minNoticeMinutes:0,slotIntervalMinutes:null,version:1,updatedAt:new Date().toISOString()}});
     if(path.endsWith("/hours"))return Response.json({data:null});
     if(path.includes("/time-off?"))return Response.json({data:[]});
     if(path.includes("/availability?")){
       const from=parsed.searchParams.get("from")!,to=parsed.searchParams.get("to")!;
       const durationMinutes=Number(parsed.searchParams.get("duration_minutes"));
       check(durationMinutes>0,"missing reviewed duration");
       if(movePhase){check(durationMinutes===60&&!parsed.searchParams.has("staff_user_id")&&!parsed.searchParams.has("service_id"),"connected move did not preserve unassigned original duration");}
       const slotStart=Date.parse(from)+(movePhase?36:12)*3600_000;
       slot={start:new Date(slotStart).toISOString(),end:new Date(slotStart+durationMinutes*60_000).toISOString()};
       return Response.json({calendarId:1,timezone,durationMinutes,from,to,slots:movePhase?[slot]:liveHold||booked?[]:[slot]});
     }
     if(path.includes("/bookings/bookings?"))return Response.json({data:booked?[booked]:[]});
   }
   if(movePhase&&method==="PATCH"){
     check(path.endsWith("/bookings/"+movedBookingId)&&typeof init?.body==="string"&&booked,"unexpected move request");
     const body=JSON.parse(init.body);
     check(Object.keys(body).sort().join(",")==="endsAt,expectedVersion,startsAt"&&body.expectedVersion===1&&body.startsAt===slot.start&&body.endsAt===slot.end,"move payload changed assignment/price/version");
     check(new Headers(init.headers).get("Idempotency-Key"),"move retry key absent");
     check(moveCount++===0,"duplicate move");
     booked={...booked,startsAt:slot.start,endsAt:slot.end,version:2};
     return Response.json(booked);
   }
   check(method==="POST"&&typeof init?.body==="string",`Unexpected fixture path ${path}`);
   const body=JSON.parse(init.body);
   check(!("companyId" in body),"client sent tenant override");
   if(path.endsWith("/holds")){
     check(!liveHold&&!booked&&holdCount<2,"unexpected repeat hold");
     check(body.calendarId===1&&body.staffUserId===staffId&&body.startsAt===slot.start&&body.endsAt===slot.end&&!body.metadata,"hold leaked customer details or changed slot");
     liveHold={...body,id:holdIds[holdCount++],expiresAt:new Date(Date.now()+600_000).toISOString()};
     return Response.json(liveHold,{status:201});
   }
   if(path.endsWith("/release")){
     check(liveHold&&path.includes(String(liveHold.id))&&!Object.keys(body).length,"release did not address exact hold");
     releaseCount++;liveHold=null;return Response.json({released:true});
   }
   if(path.endsWith("/bookings/bookings")){
     check(liveHold&&body.holdId===liveHold.id&&body.serviceId===serviceId&&body.staffUserId===staffId&&body.startsAt===slot.start,"confirmation failed exact hold match");
     check(body.metadata.customer_name==="Synthetic customer"&&body.metadata.customer_email==="synthetic@example.test","contact not confirmed");
     check(new Headers(init.headers).get("Idempotency-Key"),"booking retry key absent");
     bookingCount++;liveHold=null;
     booked={id:bookingId,calendarId:1,startsAt:slot.start,endsAt:slot.end,status:"confirmed",version:1,staffUserId:staffId,serviceId,serviceVersion,priceCents:serviceDuration*200,currency:"AUD"};
     return Response.json(booked,{status:201});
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
 await wait(()=>!button("Find available slots")?.disabled,"booking selection rejected");
 await search();
 serviceVersion=2;serviceDuration=90;
 await act(async()=>{await client.invalidateQueries({queryKey:["booking-services",companyId,actor]});});
 await wait(()=>document.body.textContent?.includes("The service changed since this search"),"stale service review not surfaced");
 check(!button("Reserve slot for 10 minutes")&&holdCount===0&&bookingCount===0,"stale slot still offered a write");
 await search();
 check(Date.parse(slot.end)-Date.parse(slot.start)===90*60_000,"fresh search did not use current duration");
 await click("Reserve slot for 10 minutes");
 await wait(()=>button("Release reservation"),"reservation card did not mount");
 serviceVersion=3;serviceDuration=75;
 await act(async()=>{await client.invalidateQueries({queryKey:["booking-services",companyId,actor]});});
 await wait(()=>button("Confirm reserved booking")?.disabled,"stale reservation confirmation still enabled");
 const form=button("Confirm reserved booking")?.closest("form");check(form,"held form missing");
 await act(async()=>{form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await delay(0);});
 check(bookingCount===0&&!button("Release reservation")?.disabled,"stale reservation attempted write or blocked release");
 check(holdCount===1&&bookingCount===0,"hold created a booking");
 check(labelField<HTMLSelectElement>("Calendar","select").disabled,"reserved slot must pin calendar");
 await click("Release reservation");
 await wait(()=>!button("Release reservation"),"release card stayed visible");
 check(releaseCount===1&&!liveHold,"release not confirmed");
 await search();
 check(Date.parse(slot.end)-Date.parse(slot.start)===75*60_000,"next search did not use new duration");
 await click("Reserve slot for 10 minutes");
 await wait(()=>button("Confirm reserved booking")&&!button("Confirm reserved booking")?.disabled,"second hold not rendered");
 await change(labelField<HTMLInputElement>("Customer name","input"),"Synthetic customer");
 await change(labelField<HTMLInputElement>("Email","input"),"synthetic@example.test");
 await click("Confirm reserved booking");
 await wait(()=>document.body.textContent?.includes(`Booking ${bookingId} — confirmed.`),"verified booking receipt not shown");
 check(Number(holdCount)===2&&Number(releaseCount)===1&&Number(bookingCount)===1&&!liveHold,"unexpected writes");
 movePhase=true;serviceVersion=4;serviceDuration=90;
 const fromField=labelField<HTMLInputElement>("From","input");
 const originalStart=new Date(Date.parse(fromField.value+"T00:00:00Z")+34*3600_000).toISOString();
 booked={id:movedBookingId,calendarId:1,startsAt:originalStart,endsAt:new Date(Date.parse(originalStart)+60*60_000).toISOString(),status:"confirmed",version:1,staffUserId:null,serviceId,serviceVersion:1,priceCents:12000,currency:"AUD"};
 await act(async()=>{await Promise.all([client.invalidateQueries({queryKey:["booking-services",companyId,actor]}),client.invalidateQueries({queryKey:["booking-list",companyId,actor]})]);});
 await wait(()=>document.body.textContent?.includes(movedBookingId)&&button("Move"),"connected booking absent");
 await change(labelField<HTMLSelectElement>("Staff","select"),"");
 check(button("Find available slots")?.disabled,"new booking without staff allowed");
 await click("Move");
 check(document.body.textContent?.includes("Booking staff remains unassigned; any linked visit moves only if the server confirms it can be moved safely."),"unassigned move review missing");
 await click("Find available slots");
 await wait(()=>button("Confirm move"),"move slot unavailable");
 await change(labelField<HTMLSelectElement>("Available slot","select"),slot.start);
 await click("Confirm move");
 await wait(()=>document.body.textContent?.includes(`Booking ${movedBookingId} — confirmed.`),"move receipt absent");
 check(Number(moveCount)===1&&Number(bookingCount)===1&&Number(holdCount)===2&&Number(releaseCount)===1,"move made other writes");
 check(booked.staffUserId===null&&booked.priceCents===12000&&booked.version===2,"move altered original assignment or price");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("BOOKING_HOLD_BROWSER_PASS"),(error:unknown)=>console.error(`BOOKING_HOLD_BROWSER_FAIL: ${error instanceof Error?error.message:String(error)}`));
