import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import AcademyEnrolmentPanel from "@/components/academy/AcademyEnrolmentPanel";
import type {LearnerScope} from "@/lib/academy-scope";
const companyId="11111111-1111-1111-1111-111111111111",learnerId="22222222-2222-2222-2222-222222222222",actorId="synthetic-owner";
const scope:LearnerScope={companyId,actorId,role:"owner"};
const course={courseId:"residential",title:"Synthetic course"};
const header="Bearer header."+btoa(JSON.stringify({companyId,userId:actorId})).replace(/=+$/,"")+".fixture";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
const button=(label:string)=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent?.trim()===label);
async function wait(fn:()=>unknown,m:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(20);});}throw Error(m);}
async function click(label:string){const b=button(label);check(b&&!b.disabled,"Unavailable "+label);await act(async()=>{b.click();await delay(0);});}
async function selectStaff(){
 const el=document.querySelector("select");check(el&&Array.from(el.options).some(o=>o.value===learnerId),"eligible staff missing");
 await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")!.set!.call(el,learnerId);el.dispatchEvent(new Event("change",{bubbles:true}));await delay(0);});
}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 let gets=0,posts=0,enrolled=0,lost=false;
 window.fetch=async(url,init)=>{
  const path=String(url);check(new Headers(init?.headers).get("Authorization")===header,"wrong bearer");
  if(path.startsWith("/api/desk/business/staff?")){gets++;check(!init?.method||init.method==="GET","wrong staff method");return Response.json({data:[{id:learnerId,companyId,name:"Synthetic staff",role:"member"}]});}
  check(path==="/api/academy/courses/residential/enrolments"&&init?.method==="POST","unexpected route");posts++;
  const body=JSON.parse(String(init?.body));check(Object.keys(body).length===1&&body.learnerId===learnerId,"wrong selection");
  check(init?.credentials==="omit"&&init.redirect==="error","request not pinned");
  if(lost)throw new TypeError("synthetic lost response");
  return Response.json({data:{courseId:course.courseId,learnerId,status:"ACTIVE"}});
 };
 async function mount(role:LearnerScope["role"]){
  const q=new QueryClient({defaultOptions:{queries:{retry:false}}}),root=createRoot(document.getElementById("enrolment-test")!);
  await act(async()=>root.render(<QueryClientProvider client={q}><AcademyEnrolmentPanel scope={{...scope,role}} course={course} currentHeader={()=>header} onEnrolled={id=>{check(id===learnerId,"wrong receipt");enrolled++;}}/></QueryClientProvider>));
  return async()=>{await act(async()=>root.unmount());q.clear();};
 }
 let unmount=await mount("member");check(!button("Search staff")&&gets===0&&posts===0,"member saw assignment");await unmount();
 unmount=await mount("owner");check(gets===0&&posts===0,"implicit staff search or assignment");
 await click("Search staff");await wait(()=>document.querySelector("select option[value='"+learnerId+"']"),"directory unavailable");
 check(button("Assign selected course")?.disabled,"implicit learner selection");await selectStaff();
 await click("Assign selected course");await wait(()=>document.body.textContent?.includes("Enrolment is active"),"receipt not rendered");
 check(gets===1&&posts===1&&enrolled===1,"unexpected first assignment");
 lost=true;await click("Search staff");await wait(()=>document.querySelector("select option[value='"+learnerId+"']")&&!document.querySelector("select")?.disabled,"second directory unavailable");
 await selectStaff();await click("Assign selected course");await wait(()=>document.body.textContent?.includes("No automatic retry"),"unknown result not held");
 check(posts===2&&enrolled===1,"lost reply retried or claimed success");
 await unmount();unmount=await mount("owner");check(document.body.textContent?.includes("No automatic retry")&&!button("Assign selected course")&&posts===2,"unknown state disappeared on reopen");
 await click("I checked with the learner; start a fresh selection");
 check(button("Search staff")&&posts===2&&!button("Assign selected course"),"acknowledgement auto-dispatched or carried selection");
 await unmount();
}
void run().then(()=>console.log("ACADEMY_ENROLMENT_BROWSER_PASS"),e=>console.error("ACADEMY_ENROLMENT_BROWSER_FAIL: "+String(e)));
