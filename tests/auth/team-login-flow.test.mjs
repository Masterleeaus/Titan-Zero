import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';
register();
const keys={native:'auth_token',token:'team_member_token',member:'team_member_data',team:'team_data',permissions:'team_permissions'};
const values=new Map();
let mutations=0, onRead=null, onWrite=null;
const storage={
  getItem(k){if(onRead)onRead(k);return values.get(k)??null;},
  setItem(k,v){if(onWrite)onWrite(k,String(v));mutations++;values.set(k,String(v));},
  removeItem(k){if(onWrite)onWrite(k,null);mutations++;values.delete(k);},
};
globalThis.window={localStorage:storage};globalThis.localStorage=storage;
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {TeamAuth}=await import('../../client/src/lib/team-auth.ts');
const {AuthUnavailableError}=await import('../../client/src/lib/auth-transport.ts');
const {captureTeamLoginScope,persistTeamLogin,requestTeamLogin}=await import('../../client/src/lib/team-login-flow.ts');
const payload=type=>({token:'fixture-team-token',member:{id:'fixture-member',email:'synthetic@example.invalid',name:'Synthetic'},team:{id:'fixture-team',type}});
const baseline=()=>{values.clear();values.set(keys.native,'fixture-native');values.set(keys.member,'{"id":"old"}');values.set(keys.team,'{"id":"old-team","type":"admin"}');values.set(keys.permissions,'["stale"]');mutations=0;onRead=onWrite=null;};
const snapshot=()=>Object.fromEntries(values);
function makeWinner(withToken=true){values.set(keys.member,'{"id":"winner-member"}');values.set(keys.team,'{"id":"winner-team","type":"user"}');if(withToken)values.set(keys.token,'winner-token');}
const valid=(type='admin',scope=captureTeamLoginScope())=>persistTeamLogin(payload(type),'SYNTHETIC@example.invalid',type,scope);
test('verified team session uses independent native token and drops stale guest permissions',()=>{
 baseline();assert.equal(TeamAuth.isAdminTeamMember(),false);assert.equal(TeamAuth.isAuthenticated(),false);
 assert.equal(valid().id,'fixture-member');assert.equal(AuthStorage.getToken(),'fixture-native');
 assert.equal(TeamAuth.getToken(),'fixture-team-token');assert.equal(TeamAuth.getTeamType(),'admin');assert.equal(TeamAuth.isAdminTeamMember(),true);assert.equal(values.has(keys.permissions),false);
});
test('strict capture and write reads refuse unavailable native, team and metadata storage',()=>{
 for(const key of [keys.native,keys.token,keys.member,keys.team,keys.permissions]){
  baseline();const before=snapshot();onRead=k=>{if(k===key)throw Error('unavailable');};assert.throws(captureTeamLoginScope,AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);
  baseline();const scope=captureTeamLoginScope(),beforeWrite=snapshot();onRead=k=>{if(k===key)throw Error('unavailable');};assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),beforeWrite);
 }
});
test('malformed success, wrong portal or stale actor never writes',()=>{
 for(const bad of [null,{}, {...payload('admin'),token:123},{...payload('admin'),member:{id:'m',email:'other@example.invalid'}},{...payload('admin'),team:{id:'t',type:'user'}},{...payload('admin'),team:{type:'admin'}}]){
  baseline();const before=snapshot();assert.throws(()=>persistTeamLogin(bad,'synthetic@example.invalid','admin',captureTeamLoginScope()),AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);
 }
 baseline();const scope=captureTeamLoginScope();values.set(keys.native,'new-native');const before=snapshot();assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);
});
test('exact rollback after each storage failure restores prior guest metadata and native',()=>{
 for(const key of [keys.member,keys.team,keys.permissions,keys.token]){
  baseline();const before=snapshot(),scope=captureTeamLoginScope();let fired=false;onWrite=k=>{if(k===key&&!fired){fired=true;throw Error('write failed');}};
  assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.deepEqual(snapshot(),before);
 }
});
test('existing winner, pending partial winner and failed-write partial winner are never overwritten or cleared',()=>{
 baseline();makeWinner();let before=snapshot();assert.throws(()=>valid(),AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);
 baseline();let scope=captureTeamLoginScope();makeWinner(false);before=snapshot();assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);
 baseline();scope=captureTeamLoginScope();onWrite=k=>{if(k===keys.team){makeWinner(false);throw Error('lost write');}};assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.equal(values.get(keys.member),'{"id":"winner-member"}');assert.equal(values.get(keys.team),'{"id":"winner-team","type":"user"}');assert.equal(values.get(keys.native),'fixture-native');
});
test('uncertain post-token read never reports successful persistence or clears possible replacement',()=>{
 baseline();const scope=captureTeamLoginScope();onRead=k=>{if(k===keys.token&&values.get(k)==='fixture-team-token')throw Error('read unavailable');};assert.throws(()=>valid('admin',scope),AuthUnavailableError);assert.equal(values.get(keys.token),'fixture-team-token');assert.equal(values.get(keys.native),'fixture-native');
});
const pageHandler=(file,fetcher,toasts,navigations,loading,timeoutMs=250)=>{
 const source=readFileSync(new URL('../../client/src/pages/'+file+'.tsx',import.meta.url),'utf8');
 const start=source.indexOf('  const handleLogin = async');const end=source.indexOf('  return (',start);assert.ok(start>=0&&end>start);
 return runInNewContext(stripTypeScriptTypes(source.slice(start,end))+'\nhandleLogin',{
  captureTeamLoginScope,persistTeamLogin,AuthUnavailableError,requestTeamLogin:(type,data)=>requestTeamLogin(type,data,fetcher,timeoutMs),toast:v=>toasts.push(v),setIsLoading:v=>loading.push(v),
  window:{location:{assign:v=>navigations.push(v)}},
 });
};
test('actual handlers reload correct team shell only after verified persistence',async()=>{
 for(const [file,type,route] of [['AdminTeamLogin','admin','/admin'],['TeamMemberLogin','user','/app']]){
  baseline();const toasts=[],nav=[],loading=[];let handler=pageHandler(file,async()=>({ok:true,json:async()=>payload(type)}),toasts,nav,loading);
  await handler({email:'synthetic@example.invalid',password:'fixture'});assert.deepEqual(nav,[route]);assert.equal(toasts[0].title,'Welcome!');assert.equal(TeamAuth.getTeamType(),type);assert.deepEqual(loading,[true,false]);assert.equal(values.get(keys.native),'fixture-native');
  for(const response of [{ok:true,json:async()=>({})},{ok:true,json:async()=>{throw Error('bad JSON');}},{ok:false,json:async()=>null}]){
   baseline();const t=[],n=[],l=[];handler=pageHandler(file,async()=>response,t,n,l);await handler({email:'synthetic@example.invalid',password:'fixture'});assert.deepEqual(n,[]);assert.equal(t[0].title,'Login failed');assert.equal(mutations,0);assert.deepEqual(l,[true,false]);
  }
  baseline();let release;const t=[],n=[],l=[];handler=pageHandler(file,()=>new Promise(resolve=>{release=resolve;}),t,n,l);
  const pending=handler({email:'synthetic@example.invalid',password:'fixture'});await Promise.resolve();makeWinner(false);release({ok:true,json:async()=>payload(type)});await pending;assert.deepEqual(n,[]);assert.equal(mutations,0);assert.equal(values.get(keys.member),'{"id":"winner-member"}');
 }
});

test('team login deadline covers held fetch and held response body without late persistence', {timeout:5000}, async()=>{
 const data={email:'synthetic@example.invalid',password:'fixture'};
 for(const [file,type,route,endpoint] of [['AdminTeamLogin','admin','/admin','/api/admin/team/auth/login'],['TeamMemberLogin','user','/app','/api/team/auth/login']]){
  for(const hold of ['fetch','body']){
   baseline();const before=snapshot();const toasts=[],nav=[],loading=[];
   let signal,entered,release;
   const began=new Promise(resolve=>{entered=resolve;});
   const held=new Promise(resolve=>{release=resolve;});
   const fetcher=(url,options)=>{
    assert.equal(url,endpoint);assert.equal(options.method,'POST');assert.equal(options.credentials,'include');
    assert.equal(options.headers['Content-Type'],'application/json');assert.deepEqual(JSON.parse(options.body),data);
    signal=options.signal;
    if(hold==='fetch'){entered();return held;}
    return Promise.resolve({ok:true,json:()=>{entered();return held;}});
   };
   const pending=pageHandler(file,fetcher,toasts,nav,loading,25)(data);
   await began;await pending;
   assert.equal(signal.aborted,true);assert.equal(mutations,0);assert.deepEqual(snapshot(),before);assert.deepEqual(nav,[]);
   assert.equal(toasts[0].description,'The sign-in request timed out. Please try again.');assert.deepEqual(loading,[true,false]);
   // A real retry wins; an old adapter that ignored abort may still complete but cannot commit.
   await pageHandler(file,async()=>({ok:true,json:async()=>({...payload(type),token:'retry-team-token'})}),toasts,nav,loading)(data);
   const committed=snapshot(),writeCount=mutations;
   assert.equal(TeamAuth.getToken(),'retry-team-token');assert.deepEqual(nav,[route]);
   release(hold==='fetch'?{ok:true,json:async()=>payload(type)}:payload(type));
   await new Promise(setImmediate);
   assert.equal(mutations,writeCount);assert.deepEqual(snapshot(),committed);assert.deepEqual(nav,[route]);assert.equal(toasts.length,2);
  }
  for(const [response,message] of [[{ok:false,json:async()=>({error:'Bad credentials'})},'Bad credentials'],[{ok:true,json:async()=>{throw Error('malformed');}},'The sign-in response could not be verified. Please try again.']]){
   baseline();const t=[],n=[],l=[];await pageHandler(file,async()=>response,t,n,l)(data);assert.equal(t[0].description,message);assert.equal(mutations,0);assert.deepEqual(n,[]);
  }
 }
});
