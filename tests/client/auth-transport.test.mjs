import test from 'node:test';
import assert from 'node:assert/strict';
import {AuthUnavailableError,AuthSessionEndedError,createRefreshController,isAuthSessionEnded,withAuthDeadline} from '../../client/src/lib/auth-transport.ts';

function fixture(token='old-token'){
 let current=token,expires=0,clears=0,updates=0;
 const storage={
  getToken:()=>current,isTokenExpired:()=>expires<=Date.now(),
  setToken(value){current=value;return true;},setTokenExpiry(seconds){expires=Date.now()+seconds*1000;return true;},
  updateLastActivity(){updates++;},clearAuth(){clears++;current=null;return true;},
 };
 return {storage,state:()=>({current,expires,clears,updates})};
}
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
test('held refresh has finite timeout and one flight, preserves session, explicit retry works',async()=>{
 const {storage,state}=fixture();let calls=0,seenSignal;
 const ctl=createRefreshController(storage,async(_url,opts)=>{calls++;seenSignal=opts.signal;return calls===1?new Promise(()=>{}):response({token:'fresh-token',expiresIn:600});},25);
 const a=ctl.refresh(),b=ctl.refresh(),c=ctl.refresh();assert.equal(a,b);assert.equal(b,c);
 const results=await Promise.allSettled([a,b,c]);assert.ok(results.every(r=>r.status==='rejected'&&r.reason instanceof AuthUnavailableError));
 assert.equal(calls,1);assert.equal(seenSignal.aborted,true);assert.equal(state().current,'old-token');assert.equal(state().clears,0);
 await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(calls,1);
 ctl.resetFailure();assert.equal(await ctl.refresh(),true);assert.equal(calls,2);assert.equal(state().current,'fresh-token');assert.equal(state().updates,1);
});
test('held response body is bounded just like held response headers',async()=>{
 const {storage,state}=fixture();let signal;
 const ctl=createRefreshController(storage,async(_url,opts)=>{signal=opts.signal;return {status:200,ok:true,json:()=>new Promise(()=>{})};},25);
 await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(signal.aborted,true);assert.equal(state().current,'old-token');assert.equal(state().clears,0);
});
test('valid refresh rotates once and cannot overwrite a newer login or resurrect logout',async()=>{
 const {storage,state}=fixture(),pending=deferred();let calls=0;
 const ctl=createRefreshController(storage,async()=>{calls++;return pending.promise;},1000);
 const a=ctl.refresh(),b=ctl.refresh();assert.equal(a,b);await Promise.resolve();pending.resolve(response({token:'rotated',expiresIn:900}));assert.equal(await a,true);assert.equal(calls,1);assert.equal(state().current,'rotated');
 const x=deferred(),later=createRefreshController(storage,()=>x.promise,1000);const old=later.refresh();storage.setToken('new-login');storage.setTokenExpiry(900);x.resolve(response({token:'stale-reply',expiresIn:900}));assert.equal(await old,true);assert.equal(state().current,'new-login');
 const y=deferred(),logoutFlight=createRefreshController(storage,()=>y.promise,1000);const old2=logoutFlight.refresh();storage.clearAuth();y.resolve(response({token:'must-not-resurrect',expiresIn:900}));assert.equal(await old2,false);assert.equal(state().current,null);
});
test('transient 429/5xx/offline/malformed response retains auth; definite auth loss clears',async()=>{
 for(const request of [
  async()=>response({error:'busy'},429),async()=>response({error:'server'},503),
  async()=>{throw new TypeError('offline');},async()=>response({token:null,expiresIn:900}),
  async()=>response({error:'proxy forbidden'},403),async()=>response({error:'bad proxy'},400),
 ]){
  const {storage,state}=fixture();const ctl=createRefreshController(storage,request,100);
  await assert.rejects(ctl.refresh(),AuthUnavailableError);assert.equal(state().current,'old-token');assert.equal(state().clears,0);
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
