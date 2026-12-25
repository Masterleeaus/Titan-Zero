import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { register } from 'tsx/esm/api';

register();
const { AuthUnavailableError } = await import('../../client/src/lib/auth-transport.ts');
const { verifiedPasswordSession } = await import('../../client/src/lib/password-login-flow.ts');

const source=readFileSync(new URL('../../client/src/pages/LoginPage.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const handleVerifyAndRegister ='),end=source.indexOf('  const handleBackToRegisterDetails',start);
assert.ok(start>=0&&end>start);
const handler=stripTypeScriptTypes(source.slice(start,end))+'\nhandleVerifyAndRegister';
const proof='a'.repeat(64),valid={token:'synthetic-session',expiresIn:900,user:{id:'fixture-user',name:'Fixture',email:'fixture@example.invalid',role:'user'}};
async function scenario({verifyStatus=200,verifyBody={success:true,signupProof:proof},regStatus=200,regBody=valid,storage='ok',mutateDetails=false,changeHeaderAt='',throwRegister=false,duplicate=false,initialNative=null,initialTeam=null,teamAppearsAt='',abortAt=''}={}){
  const details={email:'fixture@example.invalid',password:'synthetic-password',name:'Fixture',companyName:'Fixture company'};
  const calls=[],writes=[],nav=[],views=[],toasts=[],resend=[],clears=[];
  let native=initialNative,team=initialTeam;
  const header=()=>team?'Bearer '+team:native?'Bearer '+native:null;
  const snapshot=()=>({native,team,user:null,expiry:null,activity:null,teamMember:null,teamData:null,teamPermissions:null});
  const current=scope=>Object.entries(scope).every(([key,value])=>snapshot()[key]===value);
  const ctx={signupInFlight:{current:false},signupLifecycle:{current:null},AbortController,isLoading:false,registerOtpCode:'123456',registerForm:{getValues:()=>details},setIsLoading(){},setUserName(){},setPendingRedirect(){},setShowLoadingAnimation(){},t:(k,o)=>o?.defaultValue??k,toast:v=>toasts.push(v),
    AuthUnavailableError,verifiedPasswordSession,
    AuthStorage:{captureNativeLoginState:snapshot,isNativeLoginStateCurrent:current,persistGuestNativeLogin(token,user,expiresIn,scope){
      writes.push([token,user,expiresIn,scope]);
      if(!current(scope))return null;
      if(storage==='foreign'){native='unrelated';return null;}
      if(teamAppearsAt==='save'){team='new-team';return null;}
      if(storage!=='ok')return null;
      native=token;return snapshot();
    }},
    loginForm:{setValue(){}},setRegisterOtpCode(){},setOtpTimer:v=>resend.push(v),setCanResendOtp(){},setActiveView:v=>views.push(v),queryClient:{clear(){clears.push('query');}},frontDeskIntentDestination:()=>undefined,pendingInviteRedirect:()=>undefined,
    window:{location:{search:'',assign:path=>nav.push(path)}},withAuthDeadline:(fn,_timeout,signal)=>fn(signal??new AbortController().signal),
    fetch:async(url,init)=>{
      calls.push({url,body:JSON.parse(init.body)});
      if(url.endsWith('/verify-otp')){if(mutateDetails)details.email='changed@example.invalid';if(changeHeaderAt==='verify')native='unrelated';if(teamAppearsAt==='verify')team='new-team';if(abortAt==='verify')ctx.signupLifecycle.current?.abort();return {ok:verifyStatus===200,status:verifyStatus,json:async()=>verifyBody};}
      if(url.endsWith('/register')){if(changeHeaderAt==='register')native='unrelated';if(teamAppearsAt==='register')team='new-team';if(abortAt==='register')ctx.signupLifecycle.current?.abort();if(throwRegister)throw Error('synthetic lost '+proof);return {ok:regStatus===200,status:regStatus,json:async()=>regBody};}
      throw Error('unexpected fixture request');
    }};
  const fn=runInNewContext(handler,ctx);
  const submit=fn({preventDefault(){}});
  if(duplicate)await fn({preventDefault(){}});
  await submit;
  assert.equal(ctx.signupInFlight.current,false);
  assert.ok(!JSON.stringify(toasts).includes(proof));
  return {calls,writes,nav,views,toasts,resend,clears,header:header(),native,team};
}
test('one explicit signup submits immutable details and commits only an actual persisted session',async()=>{
  const r=await scenario({duplicate:true,mutateDetails:true});
  assert.equal(r.calls.length,2);
  assert.equal(r.calls[1].body.email,'fixture@example.invalid');
  assert.equal(r.calls[1].body.signupProof,proof);
  assert.equal(r.writes.length,1);
  assert.deepEqual(r.nav,['/app']);
  assert.deepEqual(r.clears,['query']);
});
test('blocked and partial browser session storage never shows registration success or redirects',async()=>{
  for(const storage of ['blocked','partial','foreign']){
    const r=await scenario({storage});
    assert.equal(r.calls.length,2);
    assert.equal(r.writes.length,1);
    assert.deepEqual(r.nav,[]);
    assert.deepEqual(r.views,['login']);
    assert.match(r.toasts.at(-1).description,/account was created/);
    assert.deepEqual(r.clears,[]);
    assert.equal(r.header,storage==='foreign'?'Bearer unrelated':null);
  }
});
test('invalid signup proof cannot send registration and ordinary invalid OTP stays retryable',async()=>{
  for(const verifyBody of [null,{}, {success:false,signupProof:proof}, {success:true,signupProof:'bad'}]){
    const r=await scenario({verifyBody});assert.equal(r.calls.length,1);assert.equal(r.writes.length,0);assert.ok(r.resend.includes(0));}
  const bad=await scenario({verifyStatus:400});assert.equal(bad.calls.length,1);assert.deepEqual(bad.resend,[]);
});
test('unexpected registration body and reply loss cannot claim account or repeat request',async()=>{
  for(const regBody of [null,{}, {...valid,success:false},{...valid,token:''},{...valid,user:{...valid.user,role:'admin'}},{...valid,user:{...valid.user,email:'foreign@example.invalid'}},{...valid,expiresIn:0}]){
    const r=await scenario({regBody});assert.equal(r.calls.length,2);assert.equal(r.writes.length,0);assert.deepEqual(r.nav,[]);assert.deepEqual(r.views,['login']);assert.match(r.toasts.at(-1).description,/could not confirm/);}
  const lost=await scenario({throwRegister:true});assert.equal(lost.calls.length,2);assert.deepEqual(lost.nav,[]);assert.deepEqual(lost.views,['login']);
});
test('a changed native header cannot be replaced by a stale signup reply',async()=>{
  const verify=await scenario({changeHeaderAt:'verify'});assert.equal(verify.calls.length,1);assert.equal(verify.writes.length,0);
  const register=await scenario({changeHeaderAt:'register'});assert.equal(register.calls.length,2);assert.equal(register.writes.length,0);assert.deepEqual(register.nav,[]);assert.equal(register.header,'Bearer unrelated');
});

test('independent native/team sessions are never silently overwritten, including a team token appearing during partial save',async()=>{
  for(const options of [{initialNative:'existing-native'},{initialTeam:'existing-team'},{initialNative:'existing-native',initialTeam:'existing-team'}]){
    const r=await scenario(options);assert.equal(r.calls.length,0);assert.equal(r.writes.length,0);assert.deepEqual(r.nav,[]);}
  for(const teamAppearsAt of ['verify','register']){
    const r=await scenario({teamAppearsAt});assert.equal(r.calls.length,teamAppearsAt==='verify'?1:2);assert.equal(r.writes.length,0);assert.equal(r.team,'new-team');assert.deepEqual(r.nav,[]);}
  for(const storage of ['ok','partial']){
    const r=await scenario({teamAppearsAt:'save',storage});assert.equal(r.writes.length,1);assert.equal(r.native,null);assert.equal(r.team,'new-team');assert.deepEqual(r.clears,[]);assert.deepEqual(r.nav,[]);}
});
test('unmounted signup attempt cannot persist or navigate on late reply',async()=>{
  for(const abortAt of ['verify','register']){
    const r=await scenario({abortAt});assert.equal(r.calls.length,abortAt==='verify'?1:2);assert.equal(r.writes.length,0);assert.deepEqual(r.nav,[]);assert.deepEqual(r.views,[]);}
});
