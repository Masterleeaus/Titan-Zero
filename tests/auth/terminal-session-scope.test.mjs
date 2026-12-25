import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { register } from "tsx/esm/api";
import { markTerminalScope, terminalScope, terminalScopeMatches, sameTerminalScope } from "../../client/src/lib/terminal-session-scope.ts";
import { AuthUnavailableError, AuthSessionEndedError, isAuthSessionEnded } from "../../client/src/lib/auth-transport.ts";
register();
const map=new Map();
globalThis.window={localStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)}};
globalThis.localStorage=window.localStorage;
const {AuthStorage}=await import("../../client/src/lib/auth-storage.ts");
const {TeamAuth}=await import("../../client/src/lib/team-auth.ts");
const {getQueryFn,retryAuthRecovery}=await import("../../client/src/lib/queryClient.ts");
const app=readFileSync(new URL("../../client/src/App.tsx",import.meta.url),"utf8");
const helper=app.slice(app.indexOf("function useTerminalSignIn("),app.indexOf("function RecoveryView("));
const compiled=stripTypeScriptTypes(helper);
const token=(actor="fixture",nonce="a")=>`e30.${Buffer.from(JSON.stringify({userId:actor,companyId:"11111111-1111-4111-8111-111111111111",nonce})).toString("base64url")}.fixture`;
const seed=(native=token(),team=null)=>{
 AuthStorage.clearAuth();AuthStorage.clearTeamAuth();retryAuthRecovery();
 if(native) {AuthStorage.setToken(native);AuthStorage.setTokenExpiry(900);}
 if(team)AuthStorage.setTeamToken(team);
 AuthStorage.updateLastActivity();
};
const ctx=url=>({queryKey:[url],signal:new AbortController().signal});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
const query=getQueryFn({on401:"throw"});
async function rejected(p){try{await p;}catch(e){return e;}throw Error("Expected refusal");}
test("private exact terminal evidence does not expose tokens or clear replacements",()=>{
 seed(token(),"team-a");const expected=terminalScope(AuthStorage),error=markTerminalScope(new AuthSessionEndedError(),expected);
 assert.equal(terminalScopeMatches(error,AuthStorage),true);
 assert.doesNotMatch(JSON.stringify(error),/team-a|fixture|Bearer/);
 AuthStorage.setTeamToken("team-b");assert.equal(terminalScopeMatches(error,AuthStorage),false);
 assert.equal(terminalScopeMatches(new AuthSessionEndedError(),AuthStorage),false);
});
test("actual native canonical query marks terminal 403 only for exact dispatched scope",async()=>{
 seed();globalThis.fetch=async()=>json({code:"ACCOUNT_SUSPENDED"},403);
 const error=await rejected(query(ctx("/api/auth/me")));
 assert.equal(isAuthSessionEnded(error),true);assert.equal(terminalScopeMatches(error,AuthStorage),true);
 AuthStorage.setToken(token("fixture","new"));assert.equal(terminalScopeMatches(error,AuthStorage),false);
 seed();const unrelated=await rejected(query(ctx("/api/settings")));assert.equal(terminalScopeMatches(unrelated,AuthStorage),false);
 globalThis.fetch=async()=>json({},403);const generic=await rejected(query(ctx("/api/auth/me")));assert.equal(terminalScopeMatches(generic,AuthStorage),false);
});
test("actual definitive native refresh loss marks empty scope and cannot clear a later replacement",async()=>{
 seed();globalThis.fetch=async()=>json({},401);
 const error=await rejected(query(ctx("/api/auth/me")));
 assert.equal(error.status,401);assert.equal(AuthStorage.getToken(),null);assert.equal(terminalScopeMatches(error,AuthStorage),true);
 AuthStorage.setToken(token("winner"));assert.equal(terminalScopeMatches(error,AuthStorage),false);
});
test("actual React hook effect checks scope at execution rather than render",()=>{
 seed();const old=markTerminalScope(new AuthSessionEndedError(),terminalScope(AuthStorage));
 let effect;let navigations=0;let ref={current:null};let ignored=null;
 const hook=runInNewContext(`${compiled}\nuseTerminalSignIn`,{
  AuthStorage,TeamAuth,AuthUnavailableError,AuthSessionEndedError,isAuthSessionEnded,terminalScope,terminalScopeMatches,markTerminalScope,sameTerminalScope,
  useRef:()=>ref,useState:()=>[ignored,value=>{ignored=value;}],useEffect:fn=>{effect=fn;},
  signInAgain:()=>{navigations++;AuthStorage.clearAuth();},
 });
 assert.equal(hook(old,false,"/login"),true);
 const winner=token("winner");AuthStorage.setToken(winner);effect();
 assert.equal(AuthStorage.getToken(),winner);assert.equal(navigations,0);
 assert.equal(hook(old,false,"/login"),false);
 assert.equal(ignored,old);
 ref={current:null};ignored=null;const fresh=markTerminalScope(new AuthSessionEndedError(),terminalScope(AuthStorage));
 assert.equal(hook(fresh,false,"/login"),true);effect();assert.equal(navigations,1);assert.equal(AuthStorage.getToken(),null);
});
test("actual team validation wrapper tags known terminal states, not malformed or changed scope",async()=>{
 const wrapper=runInNewContext(`${compiled}\nvalidateGuardTeam`,{AuthStorage,TeamAuth,AuthUnavailableError,AuthSessionEndedError,isAuthSessionEnded,terminalScope,terminalScopeMatches,markTerminalScope,sameTerminalScope});
 const team=(status)=>({member:{id:"member-fixture",status},team:{id:"team-fixture"}});
 seed(null,"team-a");globalThis.fetch=async()=>json(team("active"));assert.equal((await wrapper(new AbortController().signal,true)).valid,true);
 for(const status of ["invited","suspended","deactivated"]){
  seed(null,"team-a");globalThis.fetch=async()=>json(team(status));const error=await rejected(wrapper(new AbortController().signal,true));
  assert.equal(isAuthSessionEnded(error),true);assert.equal(terminalScopeMatches(error,AuthStorage),true);AuthStorage.setTeamToken("team-b");assert.equal(terminalScopeMatches(error,AuthStorage),false);
 }
 for(const status of [undefined,null,"unknown",{}]){
  seed(null,"team-a");globalThis.fetch=async()=>json(team(status));const error=await rejected(wrapper(new AbortController().signal,true));
  assert.equal(isAuthSessionEnded(error),false);assert.equal(terminalScopeMatches(error,AuthStorage),false);
 }
 seed(null,"team-a");globalThis.fetch=async()=>json({},401);const gone=await rejected(wrapper(new AbortController().signal,true));assert.equal(isAuthSessionEnded(gone),true);assert.equal(terminalScopeMatches(gone,AuthStorage),true);
 AuthStorage.setTeamToken("winner-team");assert.equal(terminalScopeMatches(gone,AuthStorage),false);
});
