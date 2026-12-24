import { act } from "react";
import { createRoot } from "react-dom/client";
import AssetsPage from "@/pages/AssetsPage";
import { AuthStorage } from "@/lib/auth-storage";

const co = "11111111-1111-4111-8111-111111111111", actor = "synthetic-owner";
const payload = btoa(JSON.stringify({companyId:co,userId:actor,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/, "");
const prefix = "/api/desk/business/assets";
const data = (value: unknown) => Response.json({data:value});
const writes: {path:string;body:string}[] = [];
let asset: Record<string, unknown> | null = null;
const equipment = {id:"22222222-2222-4222-8222-222222222222",companyId:co,assetType:"equipment",name:"Synthetic extractor",serialNumber:null,conditionState:"good",lifecycleState:"registered",version:1};
function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}
function by<T extends HTMLElement>(selector: string, within: ParentNode = document): T {
  const item = within.querySelector<T>(selector);
  if (!item) throw new Error(`Missing ${  selector}`);
  return item;
}
function btn(text:string,within:ParentNode=document): HTMLButtonElement {
  const item=Array.from(within.querySelectorAll("button")).find(x=>x.textContent?.trim()===text);
  if(!item)throw new Error(`Missing button ${text}`);
  return item;
}
async function change(field: HTMLInputElement|HTMLSelectElement,value:string) {
  const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),"value")?.set;
  check(setter,"Native value setter missing");
  await act(async()=>{
    setter.call(field,value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement?"change":"input",{bubbles:true}));
  });
}
const click=(item:HTMLElement)=>act(async()=>{item.click();});
const retryReady=(form:HTMLFormElement)=>Array.from(form.querySelectorAll("button")).some(item=>item.textContent?.trim()==="Retry saving"&&!item.disabled);
const warning=(within:ParentNode)=>within.querySelector('[role="alert"]')?.textContent?.includes("did not match")===true;
async function waitFor(condition:()=>boolean,label:string) {
  const deadline=performance.now()+3000;
  while(!condition()&&performance.now()<deadline) await act(async()=>{await new Promise<void>(resolve=>setTimeout(resolve,20));});
  check(condition(),label);
}
async function run() {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  check(AuthStorage.setToken(`test.${payload}.fixture`),"fixture token not stored");
  AuthStorage.setTokenExpiry(3600);
  check(navigator.locks,"Web Locks unavailable");
  window.fetch=async(url,init)=>{
    const path=String(url),method=init?.method;
    check(path.startsWith(prefix),`unexpected outbound request ${path}`);
    if(method==="GET"){
      if(path.startsWith(`${prefix}?`))return data(asset?[asset,equipment]:[equipment]);
      check(asset&&path.startsWith(`${prefix}/${asset.id}/fleet?`),"unexpected fleet read");
      const asOf=new URLSearchParams(path.split("?")[1]).get("asOf");
      return data({asset,asOf,currentOdometerKm:null,fuel:{rolling:null},serviceDues:[],renewalDues:[]});
    }
    check(typeof init?.body==="string","Expected JSON");
    const body=JSON.parse(init.body);writes.push({path,body:init.body});
    // Exercise an actually asynchronous receipt. The UI must retain and lock
    // the journal immediately, then expose the exact mismatch when it settles.
    await new Promise<void>(resolve=>setTimeout(resolve,100));
    if(path===prefix&&method==="POST"){
      const {assetId,...fields}=body;
      asset={...fields,id:assetId,companyId:co,version:1,lifecycleState:"registered"};
      return data(writes.length===1?{...asset,name:"Wrong receipt"}:asset);
    }
    check(asset&&path.startsWith(`${prefix}/${asset.id}`),"asset identity changed");
    if(path.endsWith("/condition")&&method==="PATCH"){
      asset={...asset,conditionState:body.conditionState,version:2};
      return data({...asset,id:co});
    }
    check(path.endsWith("/fleet/fuel")&&method==="POST","unexpected mutation");
    const result={...body,companyId:co,assetId:asset.id};
    return data(writes.length===4?{...result,fuelMl:1}:result);
  };
  const root=createRoot(by("#assets-test"));
  await act(async()=>{root.render(<AssetsPage/>);});
  await waitFor(()=>document.querySelector("li")?.textContent?.includes("Synthetic extractor")===true,"equipment fixture not mounted");
  check(!Array.from(document.querySelectorAll("button")).some(x=>x.textContent?.trim()==="Equipment custody"),"custody must stay hidden when its flag is absent");
  const register=by<HTMLFormElement>('form[aria-label="Register an asset"]');
  await change(by<HTMLSelectElement>("select", register),"vehicle");
  const name=by<HTMLInputElement>("input", register);
  await change(name,"Synthetic cleaning van");
  await click(btn("Register asset",register));
  check(name.value==="Synthetic cleaning van"&&name.disabled,"pending registration must retain and lock input");
  await waitFor(()=>warning(register)&&retryReady(register),"registration reconciliation warning absent or retry unavailable");
  check(name.value==="Synthetic cleaning van"&&name.disabled&&Number(writes.length)===1,"mismatched registration receipt must retain and lock input after one write");
  await click(btn("Retry saving",register));
  await waitFor(()=>name.value===""&&!name.disabled&&document.querySelector("li")?.textContent?.includes("Synthetic cleaning van")===true,"confirmed registration must clear input and mount saved asset");
  check(Number(writes.length)===2&&writes[0].body===writes[1].body,"registration retry must be byte-identical");
  await change(by<HTMLSelectElement>("li select"),"fair");
  // The condition handler awaits an asynchronous request and state update.
  // Wait for the real rejection, never substitute a success or remove the assertion.
  await waitFor(()=>document.querySelector("li [role=alert]")?.textContent?.includes("did not match")===true,"wrong asset condition receipt must not confirm");
  const conditionWrites = writes.filter(write => write.path.endsWith("/condition"));
  check(conditionWrites.length === 1 && JSON.parse(conditionWrites[0].body).conditionState === "fair",
    "condition change must send exactly one expected request");
  check(by("li [role=alert]").textContent?.includes("did not match"),"wrong asset condition receipt must not confirm");
  await click(btn("Refresh"));
  await waitFor(()=>document.querySelector<HTMLSelectElement>("li select")?.value==="fair"&&!document.querySelector("li [role=alert]"),"confirmed persisted condition absent after refresh");
  await click(btn("Fleet log"));
  await waitFor(()=>document.querySelector('form[aria-label="Record fuel"]')!==null,"fleet log did not mount");
  check(!document.querySelector('section[aria-label="Vehicle maintenance configuration"]'),"maintenance must stay hidden when its flag is absent");
  const fuel=by<HTMLFormElement>('form[aria-label="Record fuel"]');
  const litres=by<HTMLInputElement>("input", fuel);
  await change(litres,"1e1");
  check(btn("Record fuel",fuel).disabled,"scientific notation must not be accepted");
  await change(litres,"20");
  await click(btn("Record fuel",fuel));
  check(litres.value==="20"&&litres.disabled,"pending fuel save must retain and lock input");
  await waitFor(()=>warning(fuel)&&retryReady(fuel),"fuel reconciliation warning absent or retry unavailable");
  check(litres.value==="20"&&litres.disabled&&Number(writes.length)===4,"mismatched fuel receipt must retain and lock input after one write");
  await click(btn("Retry saving",fuel));
  await waitFor(()=>litres.value===""&&!litres.disabled,"exact fuel receipt must clear input");
  check(Number(writes.length)===5&&writes[3].body===writes[4].body,"fuel retry must be byte-identical");
  await act(async()=>root.unmount());
  AuthStorage.clearAuth();
}
void run().then(()=>console.log("ASSETS_BROWSER_PASS"),(error:unknown)=>console.error(`ASSETS_BROWSER_FAIL: ${error instanceof Error?error.message:String(error)}`));
