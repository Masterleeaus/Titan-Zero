import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { capturePasswordLoginScope, requestPasswordLogin, verifiedPasswordSession, persistPasswordSession } from "../../client/src/lib/password-login-flow.ts";
const oldStorage=readFileSync(new URL("../../client/src/lib/auth-storage.ts",import.meta.url),"utf8");
const actual=oldStorage.match(/setAuthData\(token: string, user: StoredUser, _refreshToken\?: string, expiresIn\?: number\): boolean \{([\s\S]*?)\n[ ]{2}\},/)[1];
const oldSet=runInNewContext(`(function(token,user,_refreshToken,expiresIn){${actual}})`);
const input={token:"synthetic",user:{id:"fake-id",name:"Fixture",role:"user",email:"owner@example.test"},expiresIn:600};
const session=verifiedPasswordSession(input,"owner@example.test");
function fixture(part,during){
 let native=null,team=null,user=null,expiry=null,clears=0;
 const store={getToken:()=>native,getTeamToken:()=>team,setToken(v){if(part==="token")return false;native=v;return true;},setUser(v){if(part==="user")return false;user=v;return true;},setTokenExpiry(v){if(part==="expiry")return false;expiry=v;return true;},updateLastActivity(){},setAuthData(...args){const result=oldSet.call(this,...args);during?.(store);return result;},clearAuth(){clears++;native=null;user=null;expiry=null;return true;},removeToken(){native=null;return true;},removeUser(){user=null;return true;},changeNative(v){native=v;},changeTeam(v){team=v;},snapshot:()=>({native,team,user,expiry,clears})};return store;
}
test("partial actual setter writes cleaned; valid stays",()=>{
 for(const part of ["token","user","expiry","none"]){const red=fixture(part);const old=red.setAuthData(session.token,session.user,undefined,session.expiresIn);const green=fixture(part);const result=persistPasswordSession(session,green,capturePasswordLoginScope(green));assert.equal(result,part==="none");assert.equal(old,result);if(part!=="none"){assert.ok(red.snapshot().native||red.snapshot().user||red.snapshot().expiry);assert.deepEqual(green.snapshot(),{native:null,team:null,user:null,expiry:null,clears:1});}else assert.equal(green.getToken(),session.token);}
});
test("changed native/team, initial existing, and late replacement not cleared",()=>{
 for(const change of ["changeNative","changeTeam"]){const store=fixture("none");const scope=capturePasswordLoginScope(store);store[change]("other");assert.equal(persistPasswordSession(session,store,scope),false);assert.equal(store.snapshot().clears,0);}
 const existing=fixture("none");existing.changeNative("existing");assert.equal(persistPasswordSession(session,existing,capturePasswordLoginScope(existing)),false);
 const replaced=fixture("none",s=>s.changeNative("winner"));assert.equal(persistPasswordSession(session,replaced,capturePasswordLoginScope(replaced)),false);assert.equal(replaced.getToken(),"winner");assert.equal(replaced.snapshot().clears,0);
 const team=fixture("user",s=>s.changeTeam("winner-team"));assert.equal(persistPasswordSession(session,team,capturePasswordLoginScope(team)),false);assert.equal(team.getToken(),null);assert.equal(team.getTeamToken(),"winner-team");assert.equal(team.snapshot().clears,0);
});
test("malformed and mismatched reply rejected",()=>{
 for(const value of [null,{}, {...input,twoStepRequired:true},{...input,token:" "},{...input,user:{...input.user,id:{}}},{...input,user:{...input.user,email:"other@example.test"}},{...input,user:{...input.user,name:42}},{...input,user:{...input.user,role:""}},{...input,expiresIn:Infinity}])assert.throws(()=>verifiedPasswordSession(value,"owner@example.test"),/could not be verified/);assert.equal(verifiedPasswordSession(input,"OWNER@example.test").token,input.token);
 assert.equal(verifiedPasswordSession({...input,user:{...input.user,name:""}},"owner@example.test").user.name,"");
});
test("single bounded synthetic request and closed admin code",async()=>{
 const aborter=new AbortController();let calls=0;const result=await requestPasswordLogin({email:"owner@example.test",password:"fixture"},aborter.signal,async(path,init)=>{calls++;assert.equal(path,"/api/auth/login");assert.equal(init.method,"POST");assert.equal(init.credentials,"same-origin");return {ok:false,status:403,json:async()=>({code:"TWO_STEP_UNAVAILABLE",message:"ignore"})};});assert.equal(calls,1);assert.equal(result.code,"TWO_STEP_UNAVAILABLE");assert.equal(result.result,null);const pending=requestPasswordLogin({email:"owner@example.test",password:"fixture"},aborter.signal,async()=>({ok:true,status:200,json:()=>new Promise(()=>{})}));aborter.abort();await assert.rejects(pending,{name:"AbortError"});
});
test("mounted login handler carries lifecycle and exact persistence guard before navigation",()=>{
 const page=readFileSync(new URL("../../client/src/pages/LoginPage.tsx",import.meta.url),"utf8");
 const flow=page.slice(page.indexOf("const handleLogin ="),page.indexOf("// Step 1: Send OTP"));
 assert.match(flow,/if \(isLoading \|\| loginFlight.current\) return/);
 assert.match(flow,/requestPasswordLogin\(data, lifecycle.signal\)/);
 assert.match(flow,/if \(lifecycle.signal.aborted\) return/);
 assert.ok(flow.indexOf("isPasswordLoginGuest(AuthStorage, scope)",flow.indexOf("await requestPasswordLogin"))<flow.indexOf("startTwoStep(result)"));
 assert.ok(flow.indexOf("persistPasswordSession(session, AuthStorage, scope)")<flow.indexOf("window.location.assign"));
 assert.match(page,/loginFlight.current\?\.abort\(\)/);
 assert.match(page,/if \(!loginFlight.current\) setActiveView\(v as ViewType\)/);
});
