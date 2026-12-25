import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'tsx/esm/api';
// The application uses extensionless TypeScript imports resolved by Vite.
register();
const companyId='11111111-1111-4111-8111-111111111111';
const jwt=nonce=>'e30.'+Buffer.from(JSON.stringify({userId:'synthetic-owner',companyId,role:'user',nonce})).toString('base64url')+'.fixture';
const store=new Map();
globalThis.window={localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}};
globalThis.localStorage=globalThis.window.localStorage;
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {getQueryFn,retryAuthRecovery}=await import('../../client/src/lib/queryClient.ts');
const ctx=url=>({queryKey:[url],signal:new AbortController().signal});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const query=getQueryFn({on401:'throw'});
function deferred(){let resolve;const promise=new Promise(a=>{resolve=a;});return {promise,resolve};}
function seed(token,expired=false){AuthStorage.clearAuth();retryAuthRecovery();AuthStorage.setToken(token);AuthStorage.setTokenExpiry(expired?1:900);AuthStorage.updateLastActivity();}
test('concurrent old-token 401 retries reuse the new bearer without another refresh',async()=>{
 seed(jwt('old-valid'));const held=deferred();let firstOld=0,refreshes=0,newQueries=0;
 globalThis.fetch=async (url,opts)=>{
  if(url==='/api/auth/refresh'){refreshes++;return json({token:jwt('new-valid'),expiresIn:900});}
  const h=opts.headers.Authorization;
  if(h==='Bearer '+jwt('old-valid')){firstOld++;if(url==='/api/admin/settings')return held.promise;return json({},401);}
  assert.equal(h,'Bearer '+jwt('new-valid'));newQueries++;return json({ok:true});
 };
 const a=query(ctx('/api/auth/me')),b=query(ctx('/api/admin/settings'));assert.deepEqual(await a,{ok:true});
 held.resolve(json({},401));assert.deepEqual(await b,{ok:true});assert.equal(refreshes,1);assert.equal(newQueries,2);assert.equal(AuthStorage.getToken(),jwt('new-valid'));
});
test('public bootstrap fetch does not wait for held expired-token refresh',async()=>{
 seed(jwt('old-expired'),true);const held=deferred();let refreshes=0,publicReads=0;
 globalThis.fetch=async (url,opts)=>{
  if(url==='/api/auth/refresh'){refreshes++;return held.promise;}
  if(url==='/api/installer/status'){publicReads++;assert.equal(opts.headers.Authorization,undefined);return json({installed:true});}
  return json({id:'synthetic'});
 };
 const privateRead=query(ctx('/api/auth/me'));await Promise.resolve();
 const publicRead=await query(ctx('/api/installer/status'));assert.deepEqual(publicRead,{installed:true});assert.equal(publicReads,1);assert.equal(refreshes,1);
 held.resolve(json({token:jwt('new-valid'),expiresIn:900}));assert.deepEqual(await privateRead,{id:'synthetic'});
});
test('transient refresh error surfaces without authenticated API request or clearing token',async()=>{
 seed(jwt('offline-expired'),true);let authMe=0;
 globalThis.fetch=async url=>{if(url==='/api/auth/refresh')throw new TypeError('offline');authMe++;return json({});};
 await assert.rejects(query(ctx('/api/auth/me')),e=>e.name==='AuthUnavailableError');assert.equal(authMe,0);assert.equal(AuthStorage.getToken(),jwt('offline-expired'));
 retryAuthRecovery();globalThis.fetch=async url=>url==='/api/auth/refresh'?json({token:jwt('now-valid'),expiresIn:900}):json({id:'synthetic'});
 assert.deepEqual(await query(ctx('/api/auth/me')),{id:'synthetic'});
});
test('team 401 never rotates a regular user refresh token',async()=>{
 seed(jwt('regular-valid'));AuthStorage.setTeamToken('team-synthetic');let refreshes=0;
 globalThis.fetch=async url=>{if(url==='/api/auth/refresh')refreshes++;return json({},401);};
 await assert.rejects(query(ctx('/api/team/auth/me')),e=>e.status===401);assert.equal(refreshes,0);AuthStorage.clearTeamAuth();
});
