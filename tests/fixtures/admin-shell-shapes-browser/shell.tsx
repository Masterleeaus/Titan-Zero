import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClientProvider} from "@tanstack/react-query";
import {queryClient} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {HeaderBannerNotifications} from "@/components/HeaderBannerNotifications";
import Analytics from "@/components/admin/Analytics";
const companyId="11111111-1111-4111-8111-111111111111",actorId="synthetic-admin";
const token="header."+btoa(JSON.stringify({companyId,userId:actorId,exp:Math.floor(Date.now()/1000)+3600})).replace(/=+$/,"")+".fixture";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
async function wait(fn:()=>unknown,m:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(m);}
const metrics={totalUsers:10,totalCampaigns:2,totalCalls:3,successRate:66.7,qualifiedLeads:2,activeUsers:7,proPlanUsers:3,freePlanUsers:7,totalPhoneNumbers:2,totalContacts:4,totalKnowledgeBases:1,growthData:[],userGrowthPercent:-2.5,callGrowthPercent:0,campaignGrowthPercent:20};
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});check(AuthStorage.setToken(token),"synthetic token unavailable");AuthStorage.setTokenExpiry(3600);AuthStorage.updateLastActivity();
 let banners:unknown=[{id:'wrong',type:null,title:'Invalid banner',dismissible:true}],data:unknown={...metrics,userGrowthPercent:'1.2',successRate:'98.5'};const paths:string[]=[];
 const bannerKey=["/api/notifications/banner"],analyticsKey=["/api/admin/analytics?timeRange=30d"];
 window.fetch=async(url,init)=>{const p=String(url);check(p===bannerKey[0]||p===analyticsKey[0],"unexpected fixture path");check(!init?.method||init.method==='GET',"unexpected write");check(new Headers(init?.headers).get('Authorization')==='Bearer '+token,"wrong synthetic bearer");paths.push(p);return Response.json(p===bannerKey[0]?banners:data);};
 const root=createRoot(document.getElementById('admin-shell-test')!);
 await act(async()=>root.render(<QueryClientProvider client={queryClient}><div id="shell-mounted"><HeaderBannerNotifications/><Analytics/></div></QueryClientProvider>));
 await wait(()=>paths.length>=2&&document.querySelector('[data-testid="admin-analytics-unavailable"]'),"malformed analytics crashed or showed invented values");
 check(document.getElementById('shell-mounted')&&!document.querySelector('[data-testid="header-banner-notifications"]'),"invalid banner did not preserve shell");
 banners=[{id:'fixture',type:'system',title:'Synthetic banner',dismissible:true},{id:'invalid',type:7,title:'Bad',dismissible:true}];data=metrics;
 await act(async()=>{await Promise.all([queryClient.invalidateQueries({queryKey:bannerKey}),queryClient.invalidateQueries({queryKey:analyticsKey})]);});
 await wait(()=>document.body.textContent?.includes('Synthetic banner')&&!document.querySelector('[data-testid="admin-analytics-unavailable"]')&&document.querySelector('[data-testid="button-refresh-analytics"]'),"valid analytics/banners did not recover");
 check(!document.body.textContent?.includes('Bad'),"invalid notification row not filtered");
 await act(async()=>{queryClient.setQueryData(bannerKey,{length:1});queryClient.setQueryData(analyticsKey,{...metrics,growthData:[null]});await delay(0);});
 await wait(()=>document.querySelector('[data-testid="admin-analytics-unavailable"]')&&!document.querySelector('[data-testid="header-banner-notifications"]'),"malformed shared cache did not recover neutrally");
 await act(async()=>root.unmount());queryClient.clear();AuthStorage.clearAuth();
}
void run().then(()=>console.log('ADMIN_SHELL_SHAPES_BROWSER_PASS'),e=>console.error('ADMIN_SHELL_SHAPES_BROWSER_FAIL: '+String(e)));
