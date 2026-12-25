import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import InstallWizard from "@/pages/InstallWizard";
import i18n from "@/i18n";

const key = ["/api/installer/check"];
const delay = (ms:number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function check(value:unknown,message:string):asserts value { if(!value)throw Error(message); }
async function waitFor(predicate:()=>unknown,message:string) {
  for(let i=0;i<100;i++){if(predicate())return;await act(async()=>{await delay(30);});}
  throw Error(message);
}
const valid={canInstall:true,checks:[
  {name:"Node.js Version",status:"success",message:"Supported"},
  {name:"Database Connection",status:"success",message:"Connected"},
  {name:"Environment Variables",status:"success",message:"Configured"},
  {name:"API Keys",status:"warning",message:"Optional keys can be configured later"},
]};
async function run(){
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  await i18n.changeLanguage("en");
  let payload:unknown={canInstall:false,checks:null},reads=0;
  window.fetch=async(url,init)=>{
    check(String(url)==="/api/installer/check"&&(!init?.method||init.method==="GET"),"unexpected request");
    reads++;return Response.json(payload);
  };
  const root=createRoot(document.getElementById("installer-response-test")!);
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  await act(async()=>root.render(<QueryClientProvider client={client}><InstallWizard/></QueryClientProvider>));
  const form=()=>document.querySelector('[data-testid="input-setup-token"]');
  await waitFor(()=>reads>=1&&document.body.textContent?.includes("Check again"),"malformed check did not fail visibly");
  check(!form(),"malformed check opened install form");
  payload={...valid,canInstall:"false"};
  await act(async()=>{await client.invalidateQueries({queryKey:key});});
  await waitFor(()=>reads>=2&&document.body.textContent?.includes("Check again"),"invalid boolean not denied");check(!form(),"truthy invalid flag opened form");
  payload={...valid,checks:[...valid.checks.slice(0,3),null]};
  await act(async()=>{await client.invalidateQueries({queryKey:key});});
  await waitFor(()=>reads>=3&&document.body.textContent?.includes("Check again"),"malformed row not denied");check(!form(),"malformed row opened form");
  payload={canInstall:false,checks:[...valid.checks.slice(0,1),{name:"Database Connection",status:"error",message:"Synthetic database unavailable"},...valid.checks.slice(2)]};
  await act(async()=>{await client.invalidateQueries({queryKey:key});});
  await waitFor(()=>document.body.textContent?.includes("Synthetic database unavailable"),"valid failed check not shown");check(!form(),"failed system check opened form");
  payload=valid;
  await act(async()=>{await client.invalidateQueries({queryKey:key});});
  await waitFor(form,"valid checks did not recover install form");
  await act(async()=>{client.setQueryData(key,{canInstall:"true",checks:null});await delay(0);});
  await waitFor(()=>!form()&&document.body.textContent?.includes("Check again"),"invalid cached check left stale form");
  check(reads===5,"unexpected network or mutation");
  await act(async()=>root.unmount());client.clear();
}
void run().then(()=>console.log("INSTALLER_RESPONSE_BROWSER_PASS"),e=>console.error("INSTALLER_RESPONSE_BROWSER_FAIL: "+String(e)));
