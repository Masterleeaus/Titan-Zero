import test from 'node:test';
import assert from 'node:assert/strict';
import {AuthUnavailableError,AuthSessionEndedError,createRefreshController,isAuthSessionEnded,withAuthDeadline} from '../../client/src/lib/auth-transport.ts';

const companyA='11111111-1111-4111-8111-111111111111',companyB='22222222-2222-4222-8222-222222222222';
const jwt=(nonce,actor='actor-a',company=companyA)=>'e30.'+Buffer.from(JSON.stringify({userId:actor,...(company===null?{}:{companyId:company}),role:'user',nonce})).toString('base64url')+'.fixture';
function fixture(token=jwt('old-token')){
 let current=token,expires=0,clears=0,updates=0,team=null;
 const storage={
  getToken:()=>current,getTeamToken:()=>team,isTokenExpired:()=>expires<=Date.now(),
  setToken(value){current=value;return true;},setTokenExpiry(seconds){expires=Date.now()+seconds*1000;return true;},
  updateLastActivity(){updates++;},clearAuth(){clears++;current=null;return true;},
 };
 return {storage,changeTeam:value=>team=value,state:()=>({current,expires,clears,updates,team})};
}
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
test('held refresh has finite timeout and one flight, preserves session, explicit retry works',async()=>{
 const {storage,state}=fixture();let calls=0,seenSignal;
 const ctl=createRefreshController(storage,async(_url,opts)=>{calls++;seenSignal=opts.signal;return calls===1?new Promise(()=>{}):response({token:jwt('fresh-token'),expiresIn:600});},25);
 const a=ctl.refresh(),b=ctl.refresh(),c=ctl.refresh();assert.equal(a,b);assert.equal(b,c);
 const results=await Promise.allSettled([a,b,c]);assert.ok(results.every(r=>r.status==='rejected'&&r.reason instanceof AuthUnavailableError));
 assert.equal(calls,1);assert.equal(seenSignal.aborted,true);assert.equal(state().current,jwt('old-token'));assert.equal(state().clears,0);
 await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(calls,1);
 ctl.resetFailure();assert.equal(await ctl.refresh(),true);assert.equal(calls,2);assert.equal(state().current,jwt('fresh-token'));assert.equal(state().updates,1);
});
test('held response body is bounded just like held response headers',async()=>{
 const {storage,state}=fixture();let signal;
 const ctl=createRefreshController(storage,async(_url,opts)=>{signal=opts.signal;return {status:200,ok:true,json:()=>new Promise(()=>{})};},25);
 await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(signal.aborted,true);assert.equal(state().current,jwt('old-token'));assert.equal(state().clears,0);
});
test('valid refresh rotates once and cannot overwrite a newer login or resurrect logout',async()=>{
 const {storage,state}=fixture(),pending=deferred();let calls=0;
 const ctl=createRefreshController(storage,async()=>{calls++;return pending.promise;},1000);
 const a=ctl.refresh(),b=ctl.refresh();assert.equal(a,b);await Promise.resolve();pending.resolve(response({token:jwt('rotated'),expiresIn:900}));assert.equal(await a,true);assert.equal(calls,1);assert.equal(state().current,jwt('rotated'));
 const x=deferred(),later=createRefreshController(storage,()=>x.promise,1000);const old=later.refresh();storage.setToken(jwt('new-login'));storage.setTokenExpiry(900);x.resolve(response({token:jwt('stale-reply'),expiresIn:900}));assert.equal(await old,true);assert.equal(state().current,jwt('new-login'));
 const y=deferred(),logoutFlight=createRefreshController(storage,()=>y.promise,1000);const old2=logoutFlight.refresh();storage.clearAuth();y.resolve(response({token:jwt('must-not-resurrect'),expiresIn:900}));assert.equal(await old2,false);assert.equal(state().current,null);
});
test('transient 429/5xx/offline/malformed response retains auth; definite auth loss clears',async()=>{
 for(const request of [
  async()=>response({error:'busy'},429),async()=>response({error:'server'},503),
  async()=>{throw new TypeError('offline');},async()=>response({token:null,expiresIn:900}),
  async()=>response({error:'proxy forbidden'},403),async()=>response({error:'bad proxy'},400),
 ]){
  const {storage,state}=fixture();const ctl=createRefreshController(storage,request,100);
  await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(state().current,jwt('old-token'));assert.equal(state().clears,0);
 }
 for(const result of [response({},401),response({error:'Refresh token is required'},400),response({code:'ACCOUNT_SUSPENDED'},403)]){
  const {storage,state}=fixture();const ctl=createRefreshController(storage,async()=>result,100);
  assert.equal(await ctl.refresh(),false);assert.equal(state().current,null);assert.equal(state().clears,1);
 }
 assert.equal(isAuthSessionEnded({status:401}),true);assert.equal(isAuthSessionEnded({status:503}),false);assert.equal(isAuthSessionEnded({status:403}),false);assert.equal(isAuthSessionEnded({status:403,data:{code:'ACCOUNT_SUSPENDED'}}),true);assert.equal(isAuthSessionEnded(new AuthSessionEndedError()),true);
});
test('deadline cancellation is isolated from other operations',async()=>{
 const ctrl=new AbortController();let called=false;ctrl.abort();
 await assert.rejects(withAuthDeadline(async()=>{called=true;return 1;},100,ctrl.signal),{name:'AbortError'});assert.equal(called,false);
 const other=await withAuthDeadline(async()=>42,100);assert.equal(other,42);
});

test('refresh never adopts wrong actor or bound company; unbound same actor may acquire a company',async()=>{
 for(const [original,candidate,accepted] of [
  [jwt('old'),jwt('next'),true],
  [jwt('old','actor-a',null),jwt('bound'),true],
  [jwt('old'),jwt('different actor','actor-b'),false],
  [jwt('old'),jwt('other company','actor-a',companyB),false],
  [jwt('old'),jwt('unbound','actor-a',null),false],
  [jwt('old'),jwt('malformed company','actor-a','invalid'),false],
  [jwt('old','actor-a','invalid'),jwt('candidate'),false],
  [jwt('old'),"opaque-proxy-token",false],
 ]){
  const {storage,state}=fixture(original);let calls=0;
  const ctl=createRefreshController(storage,async()=>{calls++;return response({token:candidate,expiresIn:900});},100);
  if(accepted){assert.equal(await ctl.refresh(),true);assert.equal(state().current,candidate);assert.equal(state().updates,1);}
  else {await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(state().current,original);assert.equal(state().updates,0);assert.equal(state().clears,0);}
  if(original===jwt('old','actor-a','invalid'))assert.equal(calls,0);
 }
});
test('different identity or company winner and team arrival never accept stale refresh',async()=>{
 const original=jwt('old');
 for(const winner of [jwt('login','other-actor'),jwt('switch','actor-a',companyB)]){
  const {storage,state}=fixture(original),pending=deferred();
  const ctl=createRefreshController(storage,()=>pending.promise,100);
  const p=ctl.refresh();storage.setToken(winner);storage.setTokenExpiry(900);
  pending.resolve(response({token:jwt('stale'),expiresIn:900}));
  await assert.rejects(p,AuthUnavailableError);assert.equal(state().current,winner);assert.equal(state().updates,0);assert.equal(state().clears,0);
 }
 const {storage,state,changeTeam}=fixture(original),pending=deferred();
 const ctl=createRefreshController(storage,()=>pending.promise,100);const p=ctl.refresh();changeTeam('team-fixture');
 pending.resolve(response({token:jwt('stale'),expiresIn:900}));await assert.rejects(p,AuthUnavailableError);
 assert.equal(state().current,original);assert.equal(state().team,'team-fixture');assert.equal(state().updates,0);assert.equal(state().clears,0);
});
test('in-flight refresh is not shared by a changed account or team session',async()=>{
 for(const changed of ['actor','company','team']){
  const original=jwt('old'),{storage,state,changeTeam}=fixture(original),pending=deferred();
  let calls=0;const ctl=createRefreshController(storage,()=>{calls++;return pending.promise;},100);
  const first=ctl.refresh();await Promise.resolve();
  const winner=changed==='actor'?jwt('other','actor-b'):changed==='company'?jwt('other','actor-a',companyB):original;
  if(changed==='team')changeTeam('team-fixture');else{storage.setToken(winner);storage.setTokenExpiry(900);}
  await assert.rejects(ctl.refresh(),AuthUnavailableError);
  pending.resolve(response({token:jwt('stale'),expiresIn:900}));
  await assert.rejects(first,AuthUnavailableError);
  assert.equal(calls,1);assert.equal(state().current,winner);assert.equal(state().clears,0);
 }
});
