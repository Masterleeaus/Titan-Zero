import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';

register();
const keys={native:'auth_token',team:'team_member_token',user:'user',expiry:'token_expiry',activity:'last_activity',member:'team_member_data',teamData:'team_data',permissions:'team_permissions'};
const values=new Map(),sessions=new Map();
let onRead=null,onWrite=null,writes=[],nav=[];
const localStorage={
 getItem(k){onRead?.(k);return values.get(k)??null;},
 setItem(k,v){onWrite?.(k,String(v));writes.push(['set',k]);values.set(k,String(v));},
 removeItem(k){onWrite?.(k,null);writes.push(['remove',k]);values.delete(k);},
};
globalThis.window={localStorage,location:{search:'',assign:v=>nav.push(v),set href(v){nav.push(v);}}};
globalThis.localStorage=localStorage;
globalThis.sessionStorage={getItem:k=>sessions.get(k)??null,setItem:(k,v)=>sessions.set(k,String(v)),removeItem:k=>sessions.delete(k)};
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {AuthUnavailableError}=await import('../../client/src/lib/auth-transport.ts');
const flow=await import('../../client/src/lib/password-login-flow.ts');
const {isTwoStepChallenge,closedAdminMessage,startTwoStep,TWO_STEP_KEY}=await import('../../client/src/lib/two-step.ts');
const source=readFileSync(new URL('../../client/src/pages/LoginPage.tsx',import.meta.url),'utf8');
const begin=source.indexOf('  const handleLogin ='),end=source.indexOf('  // Confirm delivery before the OTP step or timer',begin);
assert.ok(begin>=0&&end>begin);
const handler=stripTypeScriptTypes(source.slice(begin,end))+'\nhandleLogin';
const data={email:'fixture@example.invalid',password:'fixture'};
const reply={token:'login-candidate',user:{id:'fixture-user',name:'Fixture',email:data.email,role:'user'},expiresIn:900};
const mfa={twoStepRequired:true,mode:'verify',challengeToken:'a'.repeat(64),expiresIn:300};
const snapshot=()=>Object.fromEntries(values);
function baseline(){
 values.clear();sessions.clear();values.set(keys.user,'old-user');values.set(keys.expiry,'old-expiry');values.set(keys.activity,'old-activity');
 values.set(keys.member,'old-member');values.set(keys.teamData,'old-team');values.set(keys.permissions,'old-permissions');
 onRead=onWrite=null;writes=[];nav=[];
}
function harness({beforeDispatch,afterFetch,queryClear,body=reply,status=200,fetcher}={}){
 let requests=0;const errors=[],toasts=[],loading=[],loginFlight={current:null};
 const ctx={...flow,AuthStorage,AuthUnavailableError,isTwoStepChallenge,closedAdminMessage,startTwoStep,
  isLoading:false,loginFlight,AbortController,Error,TypeError,SyntaxError,
  requestPasswordLogin:(d,signal,request,guard)=>{beforeDispatch?.();return flow.requestPasswordLogin(d,signal,request,guard);},
  fetch:async(url,options)=>{
   requests++;assert.equal(url,'/api/auth/login');assert.equal(options.method,'POST');assert.equal(options.credentials,'same-origin');assert.deepEqual(JSON.parse(options.body),data);
   afterFetch?.();return fetcher?fetcher(url,options):{ok:status===200,status,json:async()=>body};
  },
  setLoginError:v=>errors.push(v),setIsLoading:v=>loading.push(v),t:(k,o)=>o?.defaultValue??k,toast:v=>toasts.push(v),
  queryClient:{clear(){queryClear?.();}},frontDeskIntentDestination:()=>undefined,pendingInviteRedirect:()=>undefined,window,
 };
 const run=runInNewContext(handler,ctx);
 return {run:()=>run(data),requests:()=>requests,errors,toasts,loading,loginFlight};
}
function deferred(){let release;const promise=new Promise(r=>release=r);return{promise,release};}
test('actual ordinary login commits native token last and ordinary MFA handoff remains intact',async()=>{
 baseline();const h=harness();await h.run();assert.equal(h.requests(),1);assert.deepEqual(nav,['/app']);
 assert.equal(values.get(keys.native),reply.token);assert.deepEqual(writes.map(w=>w[1]),[keys.user,keys.expiry,keys.activity,keys.native]);
 assert.equal(values.get(keys.member),'old-member');assert.equal(values.get(keys.teamData),'old-team');assert.equal(values.get(keys.permissions),'old-permissions');
 baseline();const admin=harness({body:mfa});await admin.run();assert.equal(admin.requests(),1);assert.equal(writes.length,0);assert.deepEqual(nav,['/two-step']);
 assert.equal(JSON.parse(sessions.get(TWO_STEP_KEY)).challengeToken,mfa.challengeToken);
});
test('inaccessible raw storage at capture or reply never overwrites native/team or partial metadata',async()=>{
 for(const key of Object.values(keys)){
  baseline();if(key===keys.native||key===keys.team)values.set(key,'existing-hidden');onRead=k=>{if(k===key)throw Error('fixture read refusal');};
  const before=snapshot(),initial=harness();await initial.run();assert.equal(initial.requests(),0);assert.equal(writes.length,0);assert.deepEqual(snapshot(),before);assert.deepEqual(nav,[]);
  baseline();let winner;const late=harness({afterFetch:()=>{values.set(key,'winner-hidden');onRead=k=>{if(k===key)throw Error('fixture read refusal');};winner=snapshot();}});
  await late.run();assert.equal(late.requests(),1);assert.equal(writes.length,0);assert.deepEqual(snapshot(),winner);assert.deepEqual(nav,[]);
 }
});
test('guest ownership checked inside request dispatch and again before MFA handoff',async()=>{
 baseline();const before=harness({beforeDispatch:()=>values.set(keys.native,'winner')});await before.run();
 assert.equal(before.requests(),0);assert.equal(writes.length,0);assert.equal(values.get(keys.native),'winner');assert.deepEqual(nav,[]);
 baseline();const stale=harness({body:mfa,afterFetch:()=>values.set(keys.team,'winner')});await stale.run();
 assert.equal(stale.requests(),1);assert.equal(writes.length,0);assert.equal(values.get(keys.team),'winner');assert.deepEqual(nav,[]);assert.equal(sessions.has(TWO_STEP_KEY),false);
});
test('each native write refusal rolls back exact owned guest state and competing partial writer is never cleared',async()=>{
 for(const key of [keys.user,keys.expiry,keys.activity,keys.native]){
  baseline();const before=snapshot();let failed=false;
  onWrite=k=>{if(k===key&&!failed){failed=true;throw Error('fixture write refusal');}};
  const h=harness();await h.run();assert.ok(failed);assert.deepEqual(snapshot(),before);assert.deepEqual(nav,[]);assert.match(h.errors.at(-1),/could not save the session/);
 }
 for(const winner of ['native','native-partial','team-partial']){
  baseline();onWrite=k=>{if(k===keys.expiry){
   if(winner==='native')values.set(keys.native,'winner-token');
   if(winner==='team-partial')values.set(keys.teamData,'winner-team');else values.set(keys.user,'winner-user');
   throw Error('fixture replacement');
  }};
  await harness().run();assert.deepEqual(nav,[]);assert.ok(writes.every(w=>w[0]!=='remove'));
  if(winner==='team-partial')assert.equal(values.get(keys.teamData),'winner-team');else assert.equal(values.get(keys.user),'winner-user');
  if(winner==='native')assert.equal(values.get(keys.native),'winner-token');
 }
});
test('final committed scope recheck after query clear refuses stale navigation',async()=>{
 baseline();const h=harness({queryClear:()=>{values.set(keys.native,'winner');values.set(keys.user,'winner-user');}});
 await h.run();assert.deepEqual(nav,[]);assert.equal(values.get(keys.native),'winner');assert.equal(values.get(keys.user),'winner-user');
 assert.match(h.errors.at(-1),/Your session changed/);assert.ok(!h.toasts.some(t=>t.title==='loginPage.toasts.welcomeBack'));
});
test('ordinary refusal messages remain fixed and malformed success cannot create a session',async()=>{
 for(const [status,body,message] of [[401,{},/Incorrect email or password/],[429,{},/Too many/],[403,{code:'TWO_STEP_UNAVAILABLE'},/restore the configured encryption key/]]){
  baseline();const h=harness({status,body});await h.run();assert.match(h.errors.at(-1),message);assert.equal(writes.length,0);assert.deepEqual(nav,[]);
 }
 for(const body of [null,{}, {...reply,token:' '},{...reply,user:{...reply.user,email:'other@example.invalid'}}]){
  baseline();const before=snapshot(),h=harness({body});await h.run();assert.equal(writes.length,0);assert.deepEqual(snapshot(),before);assert.deepEqual(nav,[]);
 }
});
test('duplicate bounded attempt and aborted lifecycle cannot commit late response',async()=>{
 baseline();const began=deferred(),held=deferred(),h=harness({fetcher:()=>{began.release();return held.promise;}});
 const pending=h.run();await began.promise;await h.run();assert.equal(h.requests(),1);
 h.loginFlight.current.abort();await pending;held.release({ok:true,status:200,json:async()=>reply});await new Promise(setImmediate);
 assert.equal(writes.length,0);assert.deepEqual(nav,[]);
});
