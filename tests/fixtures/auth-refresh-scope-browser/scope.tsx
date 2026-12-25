import { AuthStorage } from "@/lib/auth-storage";
import { apiRequest, getQueryFn, queryClient, retryAuthRecovery } from "@/lib/queryClient";
import { AuthUnavailableError } from "@/lib/auth-transport";
const companyA="11111111-1111-4111-8111-111111111111",companyB="22222222-2222-4222-8222-222222222222";
const token=(nonce:string,actor="fixture-owner",company:string|null=companyA)=>"e30."+btoa(JSON.stringify({userId:actor,...(company===null?{}:{companyId:company}),nonce})).replace(/=+$/,"")+".fixture";
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
async function rejects(p:Promise<unknown>,label:string){try{await p;}catch(e){check(e instanceof AuthUnavailableError,label+" wrong error");return;}throw Error(label+" unexpectedly accepted");}
function native(t:string,expires=900){AuthStorage.clearTeamAuth();check(AuthStorage.setToken(t),"fixture storage unavailable");AuthStorage.setTokenExpiry(expires);AuthStorage.updateLastActivity();retryAuthRecovery();}
const json=(value:unknown,status=200)=>Response.json(value,{status});
const read=(url:string)=>getQueryFn({on401:"returnNull"})({queryKey:[url],signal:new AbortController().signal,client:queryClient,meta:undefined});
async function run(){
 try {
  for(const mode of ["POST","GET"]){
   for(const winner of [token("new","other-owner"),token("new","fixture-owner",companyB)]){
    const old=token("old");native(old);let requests=0;
    window.fetch=async(url,init)=>{check(String(url)==="/api/synthetic","unexpected refresh request");check(new Headers(init?.headers).get("Authorization")==="Bearer "+old,"wrong first actor");requests++;native(winner);return json({},401);};
    await rejects(mode==="POST"?apiRequest("POST","/api/synthetic",{fixture:true}):read("/api/synthetic"),"stale 401 "+mode);
    check(requests===1&&AuthStorage.getToken()===winner,"stale 401 reissued or changed new session");
   }
   const old=token("old"),fresh=token("fresh");native(old);let requests=0;
   window.fetch=async(url,init)=>{
    check(String(url)==="/api/synthetic","unexpected refresh");
    const header=new Headers(init?.headers).get("Authorization");
    if(requests++===0){check(header==="Bearer "+old,"initial scope wrong");native(fresh);return json({},401);}
    check(header==="Bearer "+fresh,"same-scope retry used wrong bearer");return json({okay:true});
   };
   await (mode==="POST"?apiRequest("POST","/api/synthetic",{fixture:true}):read("/api/synthetic"));check(requests===2,"fresh same scope retry missing");
   for(const change of ["actor","company","team"]){
    const old=token("expired"),winner=change==="actor"?token("new","other-owner"):token("new","fixture-owner",companyB);native(old,1);
    let refreshes=0,otherRequests=0;
    window.fetch=async(url)=>{
     if(String(url)==="/api/auth/refresh"){refreshes++;if(change==="team")AuthStorage.setTeamToken("fixture-team");else native(winner);return json({token:token("old-rotated"),expiresIn:900});}
     otherRequests++;return json({okay:true});
    };
    await rejects(mode==="POST"?apiRequest("POST","/api/synthetic",{fixture:true}):read("/api/synthetic"),"preflight scope "+mode+" "+change);
    check(refreshes===1&&otherRequests===0,"stale preflight dispatched original request");
    check(change==="team"?AuthStorage.getTeamToken()==="fixture-team":AuthStorage.getToken()===winner,"stale preflight damaged winner");
   }
  }
  for(const method of ["POST","GET"]){
   for(const change of ["native","tenant","team","team-token","anonymous"]){
    if(change==="anonymous"){AuthStorage.clearAuth();AuthStorage.clearTeamAuth();}
    else {native(token("before"));if(change==="team-token")AuthStorage.setTeamToken("before-team");}
    let sends=0;window.fetch=async()=>{sends++;return json({okay:true});};
    const inflight=method==="POST"?apiRequest("POST","/api/synthetic",{fixture:true}):read("/api/synthetic");
    if(change==="team")AuthStorage.setTeamToken("winner-team");
    else if(change==="team-token")AuthStorage.setTeamToken("different-team");
    else native(change==="tenant"?token("winner","fixture-owner",companyB):token("winner","different-owner"));
    await rejects(inflight,"initial nonexpired auth race "+method+" "+change);
    check(sends===0,"initial request used changed authorization");
   }
  }
  for(const method of ["POST","GET"]){
   for(const [status,change] of [[401,"team"],[403,"actor"],[200,"tenant"]] as const){
    native(token("terminal-old"));let sends=0;
    window.fetch=async()=>{
     sends++;
     if(change==="team"){native(token("winner","other-owner"));AuthStorage.setTeamToken("winner-team");}
     else native(change==="tenant"?token("winner","fixture-owner",companyB):token("winner","other-owner"));
     return json(status===403?{code:"ACCOUNT_SUSPENDED"}:{},status);
    };
    await rejects(method==="POST"?apiRequest("POST","/api/synthetic",{fixture:true}):read("/api/synthetic"),"stale terminal or successful response "+status);
    check(sends===1&&AuthStorage.getToken()!==null,"late reply cleared current session or resent");
   }
  }
  // An external same-actor company choice is not a server refresh of the old request.
  native(token("unbound","fixture-owner",null));let externalSends=0;
  window.fetch=async()=>{externalSends++;native(token("externally-bound"));return json({},401);};
  await rejects(apiRequest("POST","/api/synthetic",{fixture:true}),"external unbound-to-bound 401");
  check(externalSends===1,"external company choice retried old unbound mutation");
  // A server-produced first company can refresh the session, but an already dispatched
  // unbound request must not be automatically repeated under the newly bound company.
  native(token("unbound","fixture-owner",null));let oldSends=0;
  window.fetch=async(url)=>{if(String(url)==="/api/auth/refresh")return json({token:token("bound"),expiresIn:900});oldSends++;return json({},401);};
  await rejects(apiRequest("POST","/api/synthetic",{fixture:true}),"server first-company 401");
  check(oldSends===1&&AuthStorage.getToken()===token("bound"),"unbound mutation repeated under first company or refresh lost");
  // A fresh same-actor unbound token may gain its initial company from the server.
  native(token("unbound","fixture-owner",null),1);let sent=0;
  window.fetch=async(url,init)=>{if(String(url)==="/api/auth/refresh")return json({token:token("bound"),expiresIn:900});check(new Headers(init?.headers).get("Authorization")==="Bearer "+token("bound"),"wrong first-company header");sent++;return json({okay:true});};
  await read("/api/synthetic");check(sent===1,"same-actor initial company recovery blocked");
  native(token("expired"),1);let validation=0;
  window.fetch=async(url,init)=>{if(String(url)==="/api/auth/refresh")return json({},401);check(String(url)==="/api/auth/me"&&!new Headers(init?.headers).get("Authorization"),"session loss validation wrong");validation++;return json({},401);};
  check(await read("/api/auth/me")===null&&validation===1,"definitive session loss not preserved");
  native(token("expired"),1);let bootstrap=0;
  window.fetch=async(url,init)=>{check(String(url)==="/api/branding"&&!new Headers(init?.headers).get("Authorization"),"public bootstrap not independent");bootstrap++;return json({});};
  await read("/api/branding");check(bootstrap===1,"public bootstrap missing");
 } finally {AuthStorage.clearAuth();AuthStorage.clearTeamAuth();queryClient.clear();}
}
void run().then(()=>console.log("AUTH_REFRESH_SCOPE_BROWSER_PASS"),e=>console.error("AUTH_REFRESH_SCOPE_BROWSER_FAIL: "+String(e)));
