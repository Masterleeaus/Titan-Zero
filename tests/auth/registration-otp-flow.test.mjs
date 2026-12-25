import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';
register();
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {AuthUnavailableError}=await import('../../client/src/lib/auth-transport.ts');
const {requestRegistrationOtp}=await import('../../client/src/lib/registration-otp-flow.ts');
const values=new Map();let readDenied=false;
const storage={getItem(k){if(readDenied)throw Error('unavailable');return values.get(k)??null;},setItem(k,v){values.set(k,String(v));},removeItem(k){values.delete(k);}};
globalThis.window={localStorage:storage};globalThis.localStorage=storage;
const source=readFileSync(new URL('../../client/src/pages/LoginPage.tsx',import.meta.url),'utf8');
const first=source.indexOf('  const sendRegistrationOtp ='),last=source.indexOf('  // Step 2: Verify OTP and complete registration',first);
assert.ok(first>=0&&last>first);
const code=stripTypeScriptTypes(source.slice(first,last))+'\n({handleSendRegistrationOTP,handleResendRegistrationOTP})';
const user={email:'synthetic@example.invalid',name:'Synthetic'};
function fixture(initial,fetcher,timeoutMs=25){
 values.clear();readDenied=false;let currentEmail=user.email,dispatches=0;
 const events=[],signupInFlight={current:false},signupLifecycle={current:null};
 const request=(data,signal,message)=>requestRegistrationOtp(data,signal,message,(url,options)=>{
  dispatches++;assert.equal(url,'/api/auth/send-otp');assert.equal(options.method,'POST');assert.equal(options.credentials,'same-origin');
  assert.equal(options.headers['Content-Type'],'application/json');assert.deepEqual(JSON.parse(options.body),user);return fetcher(url,options);
 },timeoutMs);
 const h=runInNewContext(code,{signupInFlight,signupLifecycle,isLoading:false,activeView:initial?'register':'register-otp',canResendOtp:!initial,AbortController,AuthStorage,AuthUnavailableError,requestRegistrationOtp:request,registerForm:{getValues:()=>({...user,email:currentEmail})},setIsLoading:v=>events.push(['loading',v]),toast:v=>events.push(['toast',v]),setActiveView:v=>events.push(['view',v]),setOtpTimer:v=>events.push(['timer',v]),setCanResendOtp:v=>events.push(['resend',v]),setRegisterOtpCode:v=>events.push(['code',v]),t:k=>k,Error});
 return {events,signupLifecycle,signupInFlight,dispatches:()=>dispatches,setEmail:v=>{currentEmail=v;},run:()=>initial?h.handleSendRegistrationOTP(user):h.handleResendRegistrationOTP()};
}
const noProgress=e=>assert.ok(!e.some(([kind])=>['view','timer','resend','code'].includes(kind)));
const response=(body,ok=true)=>({ok,json:async()=>body});
test('actual send and resend progress only after explicit delivery confirmation',async()=>{
 for(const initial of [true,false]){
  let f=fixture(initial,async()=>response({success:true}));await f.run();
  assert.equal(f.dispatches(),1);assert.deepEqual(f.events.filter(e=>e[0]==='timer'),[['timer',300]]);assert.deepEqual(f.events.filter(e=>e[0]==='code'),[['code','']]);assert.deepEqual(f.events.filter(e=>e[0]==='view'),initial?[['view','register-otp']]:[]);assert.deepEqual(f.events.filter(e=>e[0]==='loading'),[['loading',true],['loading',false]]);
  for(const body of [{},{success:false},{success:1},null]){
   f=fixture(initial,async()=>response(body));await f.run();noProgress(f.events);assert.equal(f.events.find(e=>e[0]==='toast')[1].variant,'destructive');
  }
  f=fixture(initial,async()=>response({error:'Synthetic refusal'},false));await f.run();noProgress(f.events);assert.equal(f.events.find(e=>e[0]==='toast')[1].description,'Synthetic refusal');
 }
});
test('held headers and body time out with no late transition or timer', {timeout:5000}, async()=>{
 for(const initial of [true,false])for(const held of ['headers','body']){
  let entered,resolve,signal;const began=new Promise(r=>{entered=r;});const pendingBody=new Promise(r=>{resolve=r;});
  const f=fixture(initial,(_url,o)=>{signal=o.signal;if(held==='headers'){entered();return pendingBody;}return Promise.resolve({ok:true,json:()=>{entered();return pendingBody;}});});
  const pending=f.run();await began;await pending;assert.ok(signal.aborted);noProgress(f.events);assert.deepEqual(f.events.filter(e=>e[0]==='loading'),[['loading',true],['loading',false]]);
  const count=f.events.length;resolve(held==='headers'?response({success:true}):{success:true});await new Promise(setImmediate);assert.equal(f.events.length,count);
 }
});
test('email/session changes, storage refusal and unmount reject stale OTP success',async()=>{
 for(const initial of [true,false])for(const changed of ['email','native','team','read','unmount']){
  let entered,release;const ready=new Promise(r=>entered=r);const held=new Promise(r=>release=r);
  const f=fixture(initial,()=>{entered();return held;},250);const pending=f.run();await ready;
  if(changed==='email')f.setEmail('other@example.invalid');
  if(changed==='native')values.set('auth_token','replacement');
  if(changed==='team')values.set('team_member_token','replacement');
  if(changed==='read')readDenied=true;
  if(changed==='unmount')f.signupLifecycle.current.abort();
  release(response({success:true}));await pending;noProgress(f.events);
 }
 for(const initial of [true,false]){const f=fixture(initial,async()=>response({success:true}));readDenied=true;await f.run();assert.equal(f.dispatches(),0);noProgress(f.events);}
});
test('duplicate send is blocked while current attempt is pending; tab and back guards remain',async()=>{
 for(const initial of [true,false]){
  let entered,release;const ready=new Promise(r=>entered=r);const held=new Promise(r=>release=r);
  const f=fixture(initial,()=>{entered();return held;},250);const pending=f.run();await ready;await f.run();assert.equal(f.dispatches(),1);release(response({success:true}));await pending;assert.equal(f.events.filter(e=>e[0]==='timer').length,1);
 }
 assert.match(source,/onValueChange=\{\(v\) => \{ if \(signupInFlight\.current\) return; if \(!loginFlight\.current\) setActiveView/);
 assert.match(source,/const handleBackToRegisterDetails = \(\) => \{\s*if \(signupInFlight\.current\) return;/);
});
