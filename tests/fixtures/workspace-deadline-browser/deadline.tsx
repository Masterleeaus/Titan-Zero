import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {useWorkspaceNavigation} from "@/hooks/useWorkspaceNavigation";
import {AuthStorage} from "@/lib/auth-storage";
const companyId="11111111-1111-4111-8111-111111111111",actorId="synthetic-shell-owner";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
async function wait(fn:()=>unknown,message:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(message);}
function Shell({observer}:{observer?:"dashboard"}) {const nav=useWorkspaceNavigation(observer);return <section id={observer??"sidebar"}><span>Mounted shell</span><output>{nav.loading?"loading":nav.role??"neutral"}</output><ul>{nav.features.map(feature=><li key={feature.id}>{feature.id}</li>)}</ul></section>;}
const role=(id:string)=>document.querySelector('#'+id+' output')?.textContent;
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});check(AuthStorage.setToken(token),"fixture token unavailable");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 let payload:unknown={};let reads=0;let held=false;const heldSignals:AbortSignal[]=[];
 window.fetch=async(url,init)=>{check(String(url)==="/api/auth/companies"&&(!init?.method||init.method==="GET"),"unexpected fixture request");check(new Headers(init?.headers).get("Authorization")==="Bearer "+token,"wrong synthetic actor/company");reads++;if(held){check(init?.signal,"deadline signal missing");heldSignals.push(init.signal);return new Promise(()=>{});}return Response.json(payload);};
 const root=createRoot(document.getElementById("deadline-test")!),client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 await act(async()=>root.render(<QueryClientProvider client={client}><Shell/><Shell observer="dashboard"/></QueryClientProvider>));
 await wait(()=>reads>=2&&role("sidebar")==="neutral"&&role("dashboard")==="neutral","malformed response removed or failed to neutralize authenticated shell");
 check(document.querySelector('#sidebar li')?.textContent==="home"&&document.querySelectorAll('#sidebar li').length===1,"malformed response leaked scoped navigation");
 payload={activeCompanyId:companyId,companies:[{id:companyId,role:"owner"}]};await act(async()=>{await client.invalidateQueries({queryKey:["/api/auth/companies"]});});
 await wait(()=>role("sidebar")==="owner"&&role("dashboard")==="owner","valid owner scope failed to recover");check(document.querySelector('#sidebar ul')?.textContent?.includes("quotes"),"verified manager navigation not restored");
 await act(async()=>{client.setQueryData(["/api/auth/companies"],{activeCompanyId:companyId,companies:null});client.setQueryData(["/api/auth/companies","dashboard"],{activeCompanyId:companyId,companies:[null]});await delay(0);});
 await wait(()=>role("sidebar")==="neutral"&&role("dashboard")==="neutral","malformed shared cache crashed or leaked navigation");
 payload={activeCompanyId:companyId,companies:[{id:companyId,role:"member"}]};await act(async()=>{await client.invalidateQueries({queryKey:["/api/auth/companies"]});});
 await wait(()=>role("sidebar")==="member"&&role("dashboard")==="member","valid member navigation failed to recover");check(!document.querySelector('#sidebar ul')?.textContent?.includes("quotes"),"manager scope leaked to member");
 // A real default 15s deadline bounds both mounted observers even when the adapter ignores AbortSignal.
 held=true;const inflight=client.invalidateQueries({queryKey:["/api/auth/companies"]});
 await wait(()=>heldSignals.length===2&&role("sidebar")==="loading"&&role("dashboard")==="loading","held membership did not enter loading");
 await act(async()=>{await inflight;});
 await wait(()=>role("sidebar")==="neutral"&&role("dashboard")==="neutral","held read did not recover after deadline");
 check(heldSignals.every(signal=>signal.aborted),"held fetch not canceled");
 held=false;await act(async()=>{await client.invalidateQueries({queryKey:["/api/auth/companies"]});});
 await wait(()=>role("sidebar")==="member"&&role("dashboard")==="member","retry after deadline did not recover");
 await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log("WORKSPACE_DEADLINE_BROWSER_PASS"),error=>console.error("WORKSPACE_DEADLINE_BROWSER_FAIL: "+String(error)));
