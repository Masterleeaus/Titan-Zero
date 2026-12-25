import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClientProvider} from "@tanstack/react-query";
import {queryClient} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {NotificationBell} from "@/components/NotificationBell";
const companyId="11111111-1111-4111-8111-111111111111",actorId="synthetic-admin";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
async function wait(fn:()=>unknown,m:string){for(let i=0;i<80;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(m);}
const row={id:'fixture',type:'constructor',title:'Synthetic notification',message:'Safe local fixture',isRead:false,link:null,createdAt:'2026-12-25T12:00:00Z'};
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 check(AuthStorage.setToken(token),"synthetic token unavailable");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 let list:unknown=null,count:unknown={count:'2'};const paths:string[]=[];
 const listKey=["/api/notifications"],countKey=["/api/notifications/unread-count"];
 window.fetch=async(url,init)=>{const p=String(url);check(p===listKey[0]||p===countKey[0],"unexpected fixture path");check(!init?.method||init.method==='GET',"unexpected write");check(new Headers(init?.headers).get('Authorization')==='Bearer '+token,"wrong synthetic bearer");paths.push(p);return Response.json(p===listKey[0]?list:count);};
 const root=createRoot(document.getElementById('notification-bell-test')!);
 await act(async()=>root.render(<QueryClientProvider client={queryClient}><div id="bell-mounted"><NotificationBell/></div></QueryClientProvider>));
 await wait(()=>paths.length>=2,"initial queries did not run");
 await act(async()=>{(document.querySelector('[data-testid="button-notifications"]') as HTMLButtonElement).click();await delay(50);});
 await wait(()=>document.body.textContent?.includes('Notifications are unavailable right now.'),"malformed list crashed or appeared empty");
 check(document.body.textContent?.includes('Unread count unavailable'),"malformed count not disclosed");
 list=[null,row,{...row,id:'bad',createdAt:'bad'}];count={count:-1};
 await act(async()=>{await Promise.all([queryClient.invalidateQueries({queryKey:listKey}),queryClient.invalidateQueries({queryKey:countKey})]);});
 await wait(()=>document.body.textContent?.includes('Some notifications are unavailable.')&&document.querySelector('[data-testid="notification-item-fixture"]'),"partial list did not retain valid row");
 check((document.querySelector('[data-testid="button-mark-all-read"]') as HTMLButtonElement).disabled,"unknown count enabled mark-all");
 list=[row];count={count:1};
 await act(async()=>{await Promise.all([queryClient.invalidateQueries({queryKey:listKey}),queryClient.invalidateQueries({queryKey:countKey})]);});
 await wait(()=>!document.body.textContent?.includes('Unread count unavailable')&&!document.body.textContent?.includes('Some notifications are unavailable.')&&!(document.querySelector('[data-testid="button-mark-all-read"]') as HTMLButtonElement)?.disabled,"valid responses did not recover");
 list=[];count={count:0};
 await act(async()=>{await Promise.all([queryClient.invalidateQueries({queryKey:listKey}),queryClient.invalidateQueries({queryKey:countKey})]);});
 await wait(()=>document.body.textContent?.includes('No notifications yet'),"valid empty list did not render");
 await act(async()=>root.unmount());queryClient.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log('NOTIFICATION_BELL_BROWSER_PASS'),e=>console.error('NOTIFICATION_BELL_BROWSER_FAIL: '+String(e)));
