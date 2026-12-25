import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import AcademyPage from "@/pages/AcademyPage";
import {AuthStorage} from "@/lib/auth-storage";
const companyId="11111111-1111-1111-1111-111111111111",actorId="synthetic-learner",publication="a".repeat(64),courseId="residential";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId})).replace(/=+$/,"")+".fixture";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
async function wait(fn:()=>unknown,m:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(m);}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"token storage unavailable");
 AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 let statusMode="valid",reads=0,detailReads=0;
 const detailPaths:string[]=[];
 window.fetch=async(url,init)=>{
  const path=String(url);check(path.startsWith("/api/")&&(!init?.method||init.method==="GET"),"unexpected request");
  check(new Headers(init?.headers).get("Authorization")==="Bearer "+token,"wrong native bearer");
  if(path==="/api/auth/companies")return Response.json({activeCompanyId:companyId,companies:[{id:companyId,role:"member"}]});
  if(path==="/api/academy/courses")return Response.json({data:{publication,courses:[{courseId,title:"Synthetic residential",sourceGroup:"Cleaning",lessonCount:3,verticalIds:["cleaning"]}]}});
  if(path==="/api/academy/courses/residential/lessons")return Response.json({data:{courseId,lessons:["specialist","group","base"].map(id=>({id,title:id,moduleTitle:null,estimatedMinutes:1,prerequisites:[],learningOutcomes:[]}))}});
  if(path==="/api/academy/courses/residential/prerequisites"){
   reads++;if(statusMode==="deny")return Response.json({error:"Synthetic denied"},{status:403});
   return Response.json({data:{courseId,publication:statusMode==="wrong"?"b".repeat(64):publication,enrolment:"ACTIVE",lessonCount:3,prerequisiteUnlockedLessonIds:["base"]}});
  }
  if(path.startsWith("/api/academy/courses/residential/lessons/")){detailReads++;detailPaths.push(path);return Response.json({error:"Synthetic active assessment restriction"},{status:403});}
  throw Error("unexpected route");
 };
 const root=createRoot(document.getElementById("prerequisites-test")!),client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 await act(async()=>root.render(<QueryClientProvider client={client}><AcademyPage/></QueryClientProvider>));
 await wait(()=>document.body.textContent?.includes("1 of 3 lesson prerequisites unlocked"),"prerequisite status not rendered");
 check(document.body.textContent?.includes("actual access is checked separately"),"status overstated access");
 await wait(()=>document.body.textContent?.includes("This lesson requires an active course enrolment and completed prerequisites"),"detail denial not preserved");
 check(!document.body.textContent?.includes("Assign course to staff")&&!document.body.textContent?.includes("Published lesson"),"learner gained manager controls or inaccessible content");
 check(detailPaths[0]==="/api/academy/courses/residential/lessons/base","first lesson not chosen from verified unlocked set");
 const nav=()=>Array.from(document.querySelectorAll('nav[aria-label="Course lessons"] button')) as HTMLButtonElement[];
 const specialist=nav().find(b=>b.textContent?.startsWith("specialist"));
 check(specialist&&specialist.textContent?.includes("Prerequisites not yet unlocked"),"specialist label missing");
 check(nav().find(b=>b.textContent?.startsWith("base"))?.textContent?.includes("Prerequisites unlocked"),"base label missing");
 check(nav().find(b=>b.textContent?.startsWith("group"))?.textContent?.includes("Prerequisites not yet unlocked"),"group label missing");
 await act(async()=>specialist.click());
 await wait(()=>detailPaths.some(path=>path.endsWith("/specialist")),"manual locked lesson selection did not check canonical access");
 await wait(()=>document.body.textContent?.includes("This lesson requires an active course enrolment and completed prerequisites"),"manual selected detail denial missing");
 await act(async()=>{await client.invalidateQueries({queryKey:["academy",companyId,actorId,"courses",courseId,"prerequisites",publication]});});
 check(nav().find(b=>b.textContent?.startsWith("specialist"))?.getAttribute("aria-pressed")==="true","refresh overwrote manual selection");
 statusMode="deny";await act(async()=>{await client.invalidateQueries({queryKey:["academy",companyId,actorId,"courses",courseId,"prerequisites",publication]});});
 await wait(()=>document.body.textContent?.includes("Current prerequisite status unavailable"),"denial not shown");
 check(!document.body.textContent?.includes("1 of 3 lesson prerequisites unlocked"),"stale success remained after denial");
 check(!document.body.textContent?.includes("Prerequisites unlocked")&&!document.body.textContent?.includes("Prerequisites not yet unlocked"),"stale badges after denied proof");
 statusMode="wrong";await act(async()=>{await client.invalidateQueries({queryKey:["academy",companyId,actorId,"courses",courseId,"prerequisites",publication]});});
 check(!document.body.textContent?.includes("1 of 3 lesson prerequisites unlocked"),"foreign publication rendered");
 check(!document.body.textContent?.includes("Prerequisites unlocked")&&!document.body.textContent?.includes("Prerequisites not yet unlocked"),"foreign publication badges rendered");
 check(reads>=3&&detailReads>0,"missing fixture requests");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("ACADEMY_PREREQUISITES_BROWSER_PASS"),e=>console.error("ACADEMY_PREREQUISITES_BROWSER_FAIL: "+String(e)));
