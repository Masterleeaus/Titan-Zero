import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@/components/ThemeProvider";
import { BrandingProvider } from "@/components/BrandingProvider";
import LoginPage from "@/pages/LoginPage";
import { AuthStorage } from "@/lib/auth-storage";

const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
async function wait(fn:()=>unknown,message:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(message);}
const field=(id:string)=>document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
const testButton=(id:string)=>document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
async function change(id:string,value:string){const input=field(id);check(input,"missing field "+id);await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value);input.dispatchEvent(new Event("input",{bubbles:true}));});}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 AuthStorage.clearAuth();AuthStorage.clearTeamAuth();
 const language=i18next.createInstance();await language.init({lng:"en",resources:{en:{translation:{}}},fallbackLng:"en",interpolation:{escapeValue:false}});
 const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:async({queryKey})=>{if(queryKey[0]==="/api/branding")return {};if(queryKey[0]==="/api/demo-mode/status")return {enabled:false};throw Error("unexpected query");}}}});
 const root=createRoot(document.getElementById("password-login-test")!);
 let received=0;let resolveReply:((r:Response)=>void)|null=null;
 window.fetch=async(url,init)=>{
   check(String(url)==="/api/auth/login"&&init?.method==="POST","unexpected external request");
   received++;return new Promise<Response>(resolve=>{resolveReply=resolve;});
 };
 const submit=()=>{const button=testButton("button-login-submit");check(button,"submit missing");button.closest("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));};
 const reply=()=>{check(resolveReply,"response resolver missing");resolveReply(Response.json({token:"synthetic-candidate",user:{id:"synthetic-owner",name:"Fixture",role:"user",email:"owner@example.test"},expiresIn:600}));};
 const originalSet=Storage.prototype.setItem;
 try{
   await act(async()=>root.render(<I18nextProvider i18n={language}><QueryClientProvider client={client}><ThemeProvider><BrandingProvider><LoginPage/></BrandingProvider></ThemeProvider></QueryClientProvider></I18nextProvider>));
   await wait(()=>testButton("button-login-submit"),"login did not mount");
   await change("input-login-email","owner@example.test");await change("input-login-password","synthetic-fixture");
   await act(async()=>{submit();submit();await delay(0);});
   await wait(()=>received===1&&testButton("button-login-submit")?.disabled,"one bounded attempt did not start");
   await act(async()=>{testButton("link-forgot-password")?.click();await delay(0);});
   check(!field("input-forgot-email")&&field("input-login-email"),"pending login switched to another view");
   Storage.prototype.setItem=function(key,value){if(key==="user")throw Error("synthetic denied user storage");return originalSet.call(this,key,value);};
   await act(async()=>{reply();await delay(0);});
   await wait(()=>document.querySelector('[data-testid="login-error"]')?.textContent?.includes("could not save the session"),"failed storage not reported");
   check(AuthStorage.getToken()===null&&AuthStorage.getUser()===null&&localStorage.getItem("token_expiry")===null,"partial persistence left a native session");
   check(received===1,"duplicate submission");
   Storage.prototype.setItem=originalSet;
   await act(async()=>{submit();await delay(0);});
   await wait(()=>received===2&&testButton("button-login-submit")?.disabled,"second explicit attempt missing");
   AuthStorage.setToken("different-tab-fixture");
   await act(async()=>{reply();await delay(0);});
   await wait(()=>document.querySelector('[data-testid="login-error"]')?.textContent?.includes("Your session changed"),"late reply did not recognize different native scope");
   check(AuthStorage.getToken()==="different-tab-fixture"&&received===2,"late reply overwrote another session");
 }finally{
   Storage.prototype.setItem=originalSet;
   await act(async()=>root.unmount());client.clear();AuthStorage.clearAuth();AuthStorage.clearTeamAuth();
 }
}
void run().then(()=>console.log("PASSWORD_LOGIN_BROWSER_PASS"),e=>console.error("PASSWORD_LOGIN_BROWSER_FAIL: "+String(e)));
