import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {withAuthDeadline,AuthUnavailableError} from '../../client/src/lib/auth-transport.ts';
import {sameNativeRequestScope,sameNativeRefreshScope} from '../../client/src/lib/workspace-company-request.ts';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const source=read('client/src/lib/queryClient.ts'),start=source.indexOf('export async function apiRequest'),end=source.indexOf('type UnauthorizedBehavior',start);assert.ok(start>=0&&end>start);
const authStart=source.indexOf('function captureRequestAuth()'),authEnd=source.indexOf('async function ensureValidToken()',authStart);assert.ok(authStart>=0&&authEnd>authStart);
const compiled=stripTypeScriptTypes(source.slice(authStart,authEnd)+'\n'+source.slice(start,end).replace('export async function','async function'))+'\napiRequest';
const scope={expectedCompanyId:'11111111-1111-4111-8111-111111111111',expectedActorId:'fixture-actor'};
const bearer=(actor,nonce)=>`Bearer a.${Buffer.from(JSON.stringify({companyId:scope.expectedCompanyId,userId:actor,nonce})).toString('base64url')}.b`;
const initial=bearer(scope.expectedActorId,'initial'),refreshed=bearer(scope.expectedActorId,'refreshed'),foreign=bearer('foreign-actor','refreshed');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const never=()=>new Promise(()=>{});
const pause=()=>new Promise(r=>setTimeout(r,0));
function fixture({held='',retry=false,changed=false,preflight=undefined,refresh=undefined}={}){
 let header=initial,preflights=0,refreshes=0;const calls=[];
 const api=runInNewContext(compiled,{
  DOMException,AuthUnavailableError,isPublicBootstrap:()=>false,isSessionValidation:()=>false,sameNativeRequestScope,sameNativeRefreshScope,
  ensureValidToken:async()=>{preflights++;if(preflight)await preflight;return true;},
  AuthStorage:{getAuthHeader:()=>header,getTeamToken:()=>null,getToken:()=>header.slice(7),isTokenExpired:()=>false,isAuthenticated:()=>true},
  checkedWorkspaceAuthorization:(actual,company,actor)=>{assert.equal(company,scope.expectedCompanyId);assert.equal(actor,scope.expectedActorId);if(actual===foreign)throw Error('workspace changed');return actual;},
  refreshFor401:async()=>{refreshes++;if(refresh)await refresh;header=changed?foreign:refreshed;return true;},
  throwIfResNotOk:async r=>{if(!r.ok)throw Error(await r.text());},
  fetch:async(url,options)=>{
   calls.push({url,method:options.method,authorization:options.headers.Authorization,credentials:options.credentials,signal:options.signal});
   const stage=calls.length===1?'first':'retry';
   if(held===stage+'-header')return never();
   if(retry&&stage==='first')return {status:401,ok:false,text:async()=>'fixture 401'};
   if(held===stage+'-error-body')return {status:503,ok:false,text:never};
   return {status:200,ok:true,json:held===stage+'-body'?never:async()=>({enabled:false})};
  },
 });
 const read=(options,external)=>withAuthDeadline(async signal=>(await api('GET',options?'/api/auth/dashboard-mode':'/api/auth/companies',undefined,options,signal)).json(),25,external);
 return {read,api,calls,state:()=>({preflights,refreshes})};
}
for(const options of [undefined,scope])for(const held of ['first-header','first-body','first-error-body'])test(`${options?'scoped mode':'membership'} ${held} is bounded and aborted`,async()=>{const f=fixture({held});await assert.rejects(f.read(options),/timed out/);assert.equal(f.calls.length,1);assert.equal(f.calls[0].credentials,'include');assert.equal(f.calls[0].authorization,initial);assert.equal(f.calls[0].signal.aborted,true);});
test('held token preflight cannot dispatch after timeout',async()=>{const preflight=deferred(),f=fixture({preflight:preflight.promise});await assert.rejects(f.read(scope),/timed out/);assert.equal(f.calls.length,0);preflight.resolve(true);await pause();assert.equal(f.calls.length,0);});
test('held 401 token refresh cannot dispatch retry after timeout',async()=>{const refresh=deferred(),f=fixture({retry:true,refresh:refresh.promise});await assert.rejects(f.read(scope),/timed out/);assert.equal(f.calls.length,1);assert.equal(f.state().refreshes,1);refresh.resolve(true);await pause();assert.equal(f.calls.length,1);assert.equal(f.calls[0].signal.aborted,true);});
for(const held of ['retry-header','retry-body'])test(`401 retry ${held} retains same deadline and abort`,async()=>{const f=fixture({retry:true,held});await assert.rejects(f.read(scope),/timed out/);assert.equal(f.calls.length,2);assert.equal(f.state().refreshes,1);assert.equal(f.calls[1].authorization,refreshed);assert.equal(f.calls[0].signal,f.calls[1].signal);assert.equal(f.calls[1].signal.aborted,true);});
test('401 success preserves scoped second bearer, credentials and single retry',async()=>{const f=fixture({retry:true});const result=await f.read(scope);assert.equal(result.enabled,false);assert.deepEqual(f.calls.map(x=>x.authorization),[initial,refreshed]);assert.equal(f.calls[1].credentials,'include');assert.equal(f.calls[0].signal,f.calls[1].signal);assert.equal(f.state().refreshes,1);});
test('changed actor after refresh cannot replay scoped request',async()=>{const f=fixture({retry:true,changed:true});await assert.rejects(f.read(scope),/session changed/);assert.equal(f.calls.length,1);});
test('pre-aborted query never starts token preflight or fetch',async()=>{const f=fixture(),controller=new AbortController();controller.abort();await assert.rejects(f.read(scope,controller.signal),{name:'AbortError'});assert.equal(f.state().preflights,0);assert.equal(f.calls.length,0);});
test('query cancellation during held response terminates without retry',async()=>{const f=fixture({held:'first-body'}),controller=new AbortController(),promise=f.read(scope,controller.signal);await pause();controller.abort();await assert.rejects(promise,{name:'AbortError'});assert.equal(f.calls.length,1);assert.equal(f.calls[0].signal.aborted,true);});
test('both current dashboard reads use bounded, cancelable shared transport and preserve actor proof',()=>{const hook=read('client/src/hooks/useWorkspaceNavigation.ts'),page=read('client/src/pages/Dashboard.tsx');assert.match(hook,/withAuthDeadline\(async requestSignal => \(await apiRequest\("GET", "\/api\/auth\/companies", undefined, undefined, requestSignal\)\)\.json\(\), undefined, signal\)/);assert.match(page,/withAuthDeadline\(async requestSignal => \(await apiRequest\("GET", "\/api\/auth\/dashboard-mode", undefined, \{expectedCompanyId:workspace.companyId, expectedActorId:workspace.actorId\}, requestSignal\)\)\.json\(\), undefined, signal\)/);assert.match(page,/checkedWorkspaceAuthorization\(AuthStorage.getAuthHeader\(\), workspace.companyId, workspace.actorId\)/);assert.match(page,/typeof result\?\.enabled !== "boolean"/);assert.match(page,/if \(demo.data\) return/);});
