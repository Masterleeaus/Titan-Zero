import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { capturePasswordLoginScope, isPasswordLoginGuest, requestPasswordLogin, verifiedPasswordSession, persistPasswordSession } from "../../client/src/lib/password-login-flow.ts";
const input={token:"synthetic",user:{id:"fake-id",name:"Fixture",role:"user",email:"owner@example.test"},expiresIn:600};
const session=verifiedPasswordSession(input,"owner@example.test");
function fixture(part,during){
 let state={native:null,team:null,user:null,expiry:null,activity:null,teamMember:null,teamData:null,teamPermissions:null},attempts=0;
 const store={
  captureNativeLoginState:()=>({...state}),
  isNativeLoginStateCurrent:scope=>Object.entries(scope).every(([key,value])=>state[key]===value),
  persistGuestNativeLogin(token,user,expiresIn,scope){
   attempts++;assert.equal(token,session.token);assert.equal(user,session.user);assert.equal(expiresIn,session.expiresIn);
   during?.(store);
   if(part!=="none"||!this.isNativeLoginStateCurrent(scope))return null;
   state={...state,native:token,user:JSON.stringify(user),expiry:String(expiresIn),activity:"now"};
   return {...state};
  },
  changeNative:v=>{state.native=v;},changeTeam:v=>{state.team=v;},changeUser:v=>{state.user=v;},
  snapshot:()=>({...state}),attempts:()=>attempts
 };return store;
}
test("only successful strict native persistence returns a committed snapshot",()=>{
 for(const part of ["token","user","expiry","activity","none"]){
  const store=fixture(part),scope=capturePasswordLoginScope(store),before=store.snapshot();
  const committed=persistPasswordSession(session,store,scope);
  if(part==="none"){assert.equal(committed.native,session.token);assert.deepEqual(committed,store.snapshot());}
  else {assert.equal(committed,null);assert.deepEqual(store.snapshot(),before);}
  assert.equal(store.attempts(),1);
 }
});
test("changed or initial native/team, partial winner and unreadable scope never persist",()=>{
 for(const change of ["changeNative","changeTeam","changeUser"]){
  const store=fixture("none"),scope=capturePasswordLoginScope(store);store[change]("other");
  assert.equal(persistPasswordSession(session,store,scope),null);assert.equal(store.attempts(),0);
 }
 for(const change of ["changeNative","changeTeam"]){
  const existing=fixture("none");existing[change]("existing");
  assert.equal(persistPasswordSession(session,existing,capturePasswordLoginScope(existing)),null);assert.equal(existing.attempts(),0);
 }
 const replaced=fixture("none",s=>s.changeNative("winner"));assert.equal(persistPasswordSession(session,replaced,capturePasswordLoginScope(replaced)),null);assert.equal(replaced.snapshot().native,"winner");
 const team=fixture("user",s=>s.changeTeam("winner-team"));assert.equal(persistPasswordSession(session,team,capturePasswordLoginScope(team)),null);assert.equal(team.snapshot().native,null);assert.equal(team.snapshot().team,"winner-team");
 const blocked=fixture("none");blocked.captureNativeLoginState=()=>{throw Error("fixture read refusal");};
 assert.equal(capturePasswordLoginScope(blocked),null);assert.equal(isPasswordLoginGuest(blocked,null),false);assert.equal(persistPasswordSession(session,blocked,null),null);assert.equal(blocked.attempts(),0);
});
test("malformed and mismatched reply rejected",()=>{
 for(const value of [null,{}, {...input,twoStepRequired:true},{...input,token:" "},{...input,user:{...input.user,id:{}}},{...input,user:{...input.user,email:"other@example.test"}},{...input,user:{...input.user,name:42}},{...input,user:{...input.user,role:""}},{...input,expiresIn:Infinity}])assert.throws(()=>verifiedPasswordSession(value,"owner@example.test"),/could not be verified/);assert.equal(verifiedPasswordSession(input,"OWNER@example.test").token,input.token);
 assert.equal(verifiedPasswordSession({...input,user:{...input.user,name:""}},"owner@example.test").user.name,"");
});
test("single bounded synthetic request and closed admin code",async()=>{
 const aborter=new AbortController();let calls=0;const result=await requestPasswordLogin({email:"owner@example.test",password:"fixture"},aborter.signal,async(path,init)=>{calls++;assert.equal(path,"/api/auth/login");assert.equal(init.method,"POST");assert.equal(init.credentials,"same-origin");return {ok:false,status:403,json:async()=>({code:"TWO_STEP_UNAVAILABLE",message:"ignore"})};});assert.equal(calls,1);assert.equal(result.code,"TWO_STEP_UNAVAILABLE");assert.equal(result.result,null);const pending=requestPasswordLogin({email:"owner@example.test",password:"fixture"},aborter.signal,async()=>({ok:true,status:200,json:()=>new Promise(()=>{})}));aborter.abort();await assert.rejects(pending,{name:"AbortError"});
 await assert.rejects(requestPasswordLogin({email:"owner@example.test",password:"fixture"},new AbortController().signal,async()=>{calls++;throw Error("unexpected request");},()=>false),/Your session changed/);assert.equal(calls,1);
});
test("mounted login handler carries lifecycle and exact persistence guard before navigation",()=>{
 const page=readFileSync(new URL("../../client/src/pages/LoginPage.tsx",import.meta.url),"utf8");
 const flow=page.slice(page.indexOf("const handleLogin ="),page.indexOf("// Confirm delivery before the OTP step or timer"));
 assert.match(flow,/if \(isLoading \|\| loginFlight.current\) return/);
 assert.match(flow,/requestPasswordLogin\(data, lifecycle.signal, fetch, \(\) => isPasswordLoginGuest\(AuthStorage, scope\)\)/);
 assert.match(flow,/if \(lifecycle.signal.aborted\) return/);
 assert.ok(flow.indexOf("isPasswordLoginGuest(AuthStorage, scope)",flow.indexOf("await requestPasswordLogin"))<flow.indexOf("startTwoStep(result)"));
 assert.ok(flow.indexOf("persistPasswordSession(session, AuthStorage, scope)")<flow.indexOf("window.location.assign"));
 assert.ok(flow.indexOf("queryClient.clear()")<flow.indexOf("isNativeLoginStateCurrent(committed)")&&flow.indexOf("isNativeLoginStateCurrent(committed)")<flow.indexOf("window.location.assign"));
 assert.match(page,/loginFlight.current\?\.abort\(\)/);
 assert.match(page,/if \(!loginFlight.current\) setActiveView\(v as ViewType\)/);
});
