import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';
import ts from 'typescript';

register();
const values=new Map();
let onRead=null,onRemove=null,nav=[],requests=[],removes=[],cacheClears=0;
const localStorage={
 getItem(k){onRead?.(k);return values.get(k)??null;},
 setItem(k,v){values.set(k,String(v));},
 removeItem(k){onRemove?.(k);removes.push(k);values.delete(k);},
};
globalThis.window={localStorage,location:{pathname:'/app',search:'',assign:v=>nav.push(v)}};
globalThis.localStorage=localStorage;
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {TeamAuth}=await import('../../client/src/lib/team-auth.ts');
const {loginForLocation}=await import('../../client/src/lib/plugin-billing-intent.ts');
const app=readFileSync(new URL('../../client/src/App.tsx',import.meta.url),'utf8');
const begin=app.indexOf('  const handleTimeout = useCallback('),end=app.indexOf('  const { isWarningVisible',begin);
const routerBegin=app.indexOf('function Router()'),routerEnd=app.indexOf('// Same name and value as the server flag',routerBegin);
assert.ok(begin>=0&&end>begin&&routerBegin>=0&&routerEnd>routerBegin);
const timeout=stripTypeScriptTypes(app.slice(begin,end))+'\nhandleTimeout';
const routerSource=ts.transpileModule(app.slice(routerBegin,routerEnd),{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function mountedRouter(location){
 let states=[],index=0,mounted=false;
 const ui={
  ...Object.fromEntries(['AdminGuard','AdminTeamGuard','AdminRouter','AdminTeamMemberRouter','UserGuard','TeamMemberRouter','UserRouter','PublicRouter','AuthLoading','Redirect','InstallWizard'].map(x=>[x,x])),
  React:{createElement:(type,props,...children)=>({type,props,children})},useLocation:()=>[location],AuthStorage,TeamAuth,
  useState:init=>{const j=index++;if(!Object.hasOwn(states,j))states[j]=typeof init==='function'?init():init;return[states[j],v=>{states[j]=v;}];},
  useEffect:fn=>{if(!mounted)fn();},useQuery:()=>({data:{installed:true}}),console:{log(){}},window,frontDeskIntentDestination:()=>undefined,
 };
 const router=runInNewContext(routerSource+'\nRouter',ui);
 index=0;router();mounted=true;index=0;return router();
}
function seed({team=null,native=false,path='/app',search=''}={}){
 values.clear();onRead=onRemove=null;nav=[];requests=[];removes=[];cacheClears=0;
 window.location.pathname=path;window.location.search=search;values.set('last_activity','123');
 if(native){values.set('auth_token','native-token');values.set('user','native-user');values.set('token_expiry','native-expiry');}
 if(team){
  values.set('team_member_token','team-token');values.set('team_member_data','team-member');
  values.set('team_data',JSON.stringify({id:'fixture-team',type:team}));values.set('team_permissions','team-permissions');
 }
}
function harness({queryClear,fetcher}={}){
 const logoutStarted={current:false};
 const fn=runInNewContext(timeout,{
  AuthStorage,loginForLocation,window,logoutStarted,useCallback:f=>f,
  queryClient:{clear(){cacheClears++;queryClear?.();}},
  fetch:(url,options)=>{requests.push({url,options});fetcher?.();return Promise.resolve({ok:true});},
 });
 return {fn,logoutStarted};
}
test('admin and user team idle logout reaches team login without native revocation or redirect loop',()=>{
 for(const team of ['admin','user'])for(const native of [false,true]){
  seed({team,native,path:team==='admin'?'/admin':'/app/billing',search:'?origin=plugin'});
  harness().fn();
  for(const key of ['team_member_token','team_member_data','team_data','team_permissions'])assert.equal(values.has(key),false);
  assert.equal(values.get('auth_token'),native?'native-token':undefined);assert.equal(values.get('user'),native?'native-user':undefined);
  assert.equal(values.get('token_expiry'),native?'native-expiry':undefined);assert.equal(values.get('last_activity'),native?'123':undefined);
  assert.equal(requests.length,0);assert.equal(cacheClears,1);assert.deepEqual(nav,[team==='admin'?'/admin/team/login':'/team/login']);
  assert.equal(mountedRouter(nav[0]).type,'PublicRouter');
 }
});
test('native idle logout preserves login intent, keepalive and one-shot behavior',()=>{
 for(const [path,search,destination] of [['/admin','','/login'],['/app/billing','?origin=plugin','/login?intent=plugin_billing'],['/app/settings','?tab=front-desk','/login?intent=plugin_connect']]){
  seed({native:true,path,search});values.set('team_data','stale-team');
  const h=harness();h.fn();h.fn();
  for(const key of ['auth_token','user','token_expiry','last_activity'])assert.equal(values.has(key),false);
  assert.equal(values.get('team_data'),'stale-team');assert.deepEqual(nav,[destination]);assert.equal(cacheClears,1);assert.equal(requests.length,1);
  assert.equal(requests[0].url,'/api/auth/logout');assert.equal(requests[0].options.method,'POST');assert.equal(requests[0].options.credentials,'include');assert.equal(requests[0].options.keepalive,true);
 }
});
test('unreadable raw session state and failed target-token removal refuse logout and preserve both sessions',()=>{
 for(const key of ['auth_token','team_member_token','user','token_expiry','last_activity','team_member_data','team_data','team_permissions']){
  seed({team:'user',native:true});const before=Object.fromEntries(values);
  onRead=k=>{if(k===key)throw Error('fixture read refusal');};harness().fn();
  assert.deepEqual(Object.fromEntries(values),before);assert.equal(removes.length,0);assert.equal(requests.length,0);assert.equal(cacheClears,0);assert.deepEqual(nav,[]);
 }
 for(const [team,key] of [['user','team_member_token'],[null,'auth_token']]){
  seed({team,native:true});const before=Object.fromEntries(values);
  onRemove=k=>{if(k===key)throw Error('fixture remove refusal');};harness().fn();
  assert.deepEqual(Object.fromEntries(values),before);assert.equal(requests.length,0);assert.equal(cacheClears,0);assert.deepEqual(nav,[]);
 }
});
test('native replacement before first removal and team replacement during partial clear are preserved',()=>{
 seed({native:true});let reads=0;
 onRead=k=>{if(k==='auth_token'&&++reads===2)values.set('auth_token','winner');};
 harness().fn();assert.equal(values.get('auth_token'),'winner');assert.equal(removes.length,0);assert.equal(requests.length,0);assert.deepEqual(nav,[]);
 seed({team:'admin',native:true});
 onRead=k=>{if(k==='team_member_token'&&removes.includes('team_member_token')){values.set('team_member_token','winner-team');values.set('team_member_data','winner-member');}};
 harness().fn();assert.equal(values.get('team_member_token'),'winner-team');assert.equal(values.get('team_member_data'),'winner-member');
 assert.equal(values.get('auth_token'),'native-token');assert.equal(values.get('user'),'native-user');assert.equal(requests.length,0);assert.deepEqual(nav,[]);
});
test('replacement after local clear stops native request and stale route; dispatch replacement stops stale route',()=>{
 seed({native:true});harness({queryClear:()=>{values.set('auth_token','winner');values.set('user','winner-user');}}).fn();
 assert.equal(values.get('auth_token'),'winner');assert.equal(values.get('user'),'winner-user');assert.equal(requests.length,0);assert.deepEqual(nav,[]);
 seed({native:true});harness({fetcher:()=>{values.set('auth_token','winner');values.set('user','winner-user');}}).fn();
 assert.equal(values.get('auth_token'),'winner');assert.equal(values.get('user'),'winner-user');assert.equal(requests.length,1);assert.deepEqual(nav,[]);
 seed({team:'admin',native:true});harness({queryClear:()=>{values.set('team_member_token','winner-team');}}).fn();
 assert.equal(values.get('auth_token'),'native-token');assert.equal(values.get('team_member_token'),'winner-team');assert.equal(requests.length,0);assert.deepEqual(nav,[]);
});
test('known stale metadata after token removal cannot authenticate, unknown team type falls back to team login',()=>{
 seed({team:'admin'});onRemove=k=>{if(k==='team_data')throw Error('fixture metadata refusal');};harness().fn();
 assert.equal(values.has('team_member_token'),false);assert.equal(values.has('team_data'),true);assert.deepEqual(nav,['/admin/team/login']);
 assert.equal(TeamAuth.isAdminTeamMember(),false);assert.equal(mountedRouter(nav[0]).type,'PublicRouter');
 seed({team:'user'});values.set('team_data','broken');harness().fn();
 assert.equal(values.has('team_member_token'),false);assert.deepEqual(nav,['/team/login']);assert.equal(requests.length,0);
});
test('direct idle removal refuses a native clear when the team bearer is active',()=>{
 seed({team:'user',native:true});const before=Object.fromEntries(values),scope=AuthStorage.captureNativeLoginState();
 assert.equal(AuthStorage.clearOwnedIdleSession(scope,false),null);
 assert.deepEqual(Object.fromEntries(values),before);assert.equal(removes.length,0);
});
