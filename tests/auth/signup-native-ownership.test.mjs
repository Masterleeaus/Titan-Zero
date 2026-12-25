import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';

register();
const keys={native:'auth_token',team:'team_member_token',user:'user',expiry:'token_expiry',activity:'last_activity',member:'team_member_data',teamData:'team_data',permissions:'team_permissions'};
const values=new Map();
let onRead=null,onWrite=null,writes=[];
const localStorage={
 getItem(key){onRead?.(key);return values.get(key)??null;},
 setItem(key,value){onWrite?.(key,String(value));writes.push(['set',key]);values.set(key,String(value));},
 removeItem(key){onWrite?.(key,null);writes.push(['remove',key]);values.delete(key);},
};
globalThis.window={localStorage};globalThis.localStorage=localStorage;
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {AuthUnavailableError,withAuthDeadline}=await import('../../client/src/lib/auth-transport.ts');
const {verifiedPasswordSession}=await import('../../client/src/lib/password-login-flow.ts');
const source=readFileSync(new URL('../../client/src/pages/LoginPage.tsx',import.meta.url),'utf8');
const begin=source.indexOf('  const handleVerifyAndRegister ='),end=source.indexOf('  const handleBackToRegisterDetails',begin);
assert.ok(begin>=0&&end>begin);
const handler=stripTypeScriptTypes(source.slice(begin,end))+'\nhandleVerifyAndRegister';
const proof='a'.repeat(64),details={email:'fixture@example.invalid',password:'fixture',name:'Fixture',companyName:'Fixture company'};
const payload={token:'signup-candidate',expiresIn:900,user:{id:'fixture-user',name:'Fixture',email:details.email,role:'user'}};
const snapshot=()=>Object.fromEntries(values);
function baseline(){
 values.clear();values.set(keys.user,'old-user');values.set(keys.expiry,'old-expiry');values.set(keys.activity,'old-activity');
 values.set(keys.member,'old-member');values.set(keys.teamData,'old-team');values.set(keys.permissions,'old-permissions');
 onRead=onWrite=null;writes=[];
}
async function scenario({afterVerify,afterRegister,queryClear,verifyBody={success:true,signupProof:proof},regBody=payload}={}){
 const calls=[],nav=[],views=[],toasts=[];
 const ctx={
  signupInFlight:{current:false},signupLifecycle:{current:null},AbortController,isLoading:false,registerOtpCode:'123456',
  registerForm:{getValues:()=>({...details})},setIsLoading(){},t:(k,o)=>o?.defaultValue??k,toast:v=>toasts.push(v),
  AuthStorage,AuthUnavailableError,verifiedPasswordSession,withAuthDeadline,loginForm:{setValue(){}},setRegisterOtpCode(){},
  setOtpTimer(){},setCanResendOtp(){},setActiveView:v=>views.push(v),queryClient:{clear(){queryClear?.();}},
  frontDeskIntentDestination:()=>undefined,pendingInviteRedirect:()=>undefined,window:{location:{search:'',assign:path=>nav.push(path)}},
  fetch:async(url,options)=>{
   calls.push({url,body:JSON.parse(options.body),credentials:options.credentials});
   if(url.endsWith('/verify-otp')){afterVerify?.();return{ok:true,status:200,json:async()=>verifyBody};}
   assert.equal(url,'/api/auth/register');afterRegister?.();return{ok:true,status:200,json:async()=>regBody};
  },
 };
 await runInNewContext(handler,ctx)({preventDefault(){}});
 assert.equal(ctx.signupInFlight.current,false);
 assert.ok(!JSON.stringify(toasts).includes(proof));
 return {calls,nav,views,toasts};
}
test('actual first-company signup verifies proof and commits native token last',async()=>{
 baseline();const r=await scenario();
 assert.deepEqual(r.calls.map(c=>c.url),['/api/auth/verify-otp','/api/auth/register']);
 assert.deepEqual(r.calls[0].body,{email:details.email,otpCode:'123456'});
 assert.deepEqual(r.calls[1].body,{email:details.email,password:details.password,name:details.name,signupProof:proof,companyName:details.companyName});
 assert.ok(r.calls.every(c=>c.credentials==='same-origin'));assert.deepEqual(r.nav,['/app']);
 assert.equal(values.get(keys.native),payload.token);assert.deepEqual(writes.map(w=>w[1]),[keys.user,keys.expiry,keys.activity,keys.native]);
 assert.equal(values.get(keys.member),'old-member');assert.equal(values.get(keys.teamData),'old-team');assert.equal(values.get(keys.permissions),'old-permissions');
});
test('strict raw capture and response reads never mistake inaccessible storage for guest',async()=>{
 for(const key of Object.values(keys)){
  baseline();if(key===keys.native||key===keys.team)values.set(key,'existing-hidden');
  onRead=k=>{if(k===key)throw Error('fixture read refusal');};
  const before=snapshot(),r=await scenario();assert.equal(r.calls.length,0);assert.equal(writes.length,0);assert.deepEqual(snapshot(),before);assert.deepEqual(r.nav,[]);
  for(const stage of ['afterVerify','afterRegister']){
   baseline();let winner;const change=()=>{values.set(key,'winner-hidden');onRead=k=>{if(k===key)throw Error('fixture read refusal');};winner=snapshot();};
   const x=await scenario({[stage]:change});assert.equal(x.calls.length,stage==='afterVerify'?1:2);assert.equal(writes.length,0);assert.deepEqual(snapshot(),winner);assert.deepEqual(x.nav,[]);
  }
 }
});
test('observed replacement tokens and partial metadata after either HTTP reply refuse the stale signup',async()=>{
 for(const key of [keys.native,keys.team,keys.user,keys.teamData]){
  for(const stage of ['afterVerify','afterRegister']){
   baseline();let winner;const change=()=>{values.set(key,'winner');winner=snapshot();};
   const r=await scenario({[stage]:change});assert.equal(r.calls.length,stage==='afterVerify'?1:2);
   assert.equal(writes.length,0);assert.deepEqual(snapshot(),winner);assert.deepEqual(r.nav,[]);
  }
 }
});
test('each native storage write failure restores only the prior exact guest state',async()=>{
 for(const key of [keys.user,keys.expiry,keys.activity,keys.native]){
  baseline();const before=snapshot();let fired=false;
  onWrite=k=>{if(k===key&&!fired){fired=true;throw Error('fixture write refusal');}};
  const r=await scenario();assert.ok(fired);assert.deepEqual(snapshot(),before);assert.deepEqual(r.nav,[]);assert.deepEqual(r.views,['login']);
 }
});
test('native and team partial replacements during a failed write are not blanket-cleared',async()=>{
 for(const winner of ['native','native-partial','team-partial']){
  baseline();onWrite=k=>{if(k===keys.expiry){
   if(winner==='native')values.set(keys.native,'winner-token');
   if(winner!=='team-partial')values.set(keys.user,'winner-user');else values.set(keys.teamData,'winner-team');
   throw Error('fixture concurrent replacement');
  }};
  const r=await scenario();assert.deepEqual(r.nav,[]);assert.deepEqual(r.views,['login']);
  if(winner==='team-partial')assert.equal(values.get(keys.teamData),'winner-team');else assert.equal(values.get(keys.user),'winner-user');
  if(winner==='native')assert.equal(values.get(keys.native),'winner-token');
  assert.ok(writes.every(w=>w[0]!=='remove'));
 }
});
test('unknown post-token read and replacement on query clear never claim success or navigate',async()=>{
 baseline();onWrite=k=>{if(k===keys.native)onRead=q=>{if(q===keys.native)throw Error('fixture read refusal');};};
 const unknown=await scenario();assert.deepEqual(unknown.nav,[]);assert.deepEqual(unknown.views,['login']);assert.equal(values.get(keys.native),payload.token);assert.ok(writes.every(w=>w[0]!=='remove'));
 baseline();const moved=await scenario({queryClear:()=>{values.set(keys.native,'winner-token');values.set(keys.user,'winner-user');}});
 assert.deepEqual(moved.nav,[]);assert.equal(values.get(keys.native),'winner-token');assert.equal(values.get(keys.user),'winner-user');
 assert.ok(!moved.toasts.some(t=>t.title==='loginPage.toasts.registrationSuccess'));
});
test('malformed verification or registered session never commits',async()=>{
 baseline();const badProof=await scenario({verifyBody:{success:true,signupProof:'bad'}});assert.equal(badProof.calls.length,1);assert.equal(writes.length,0);
 for(const regBody of [null,{}, {...payload,token:' '},{...payload,user:{...payload.user,role:'admin'}},{...payload,user:{...payload.user,email:'other@example.invalid'}},{...payload,success:false}]){
  baseline();const before=snapshot(),r=await scenario({regBody});
  assert.equal(r.calls.length,2);assert.equal(writes.length,0);assert.deepEqual(snapshot(),before);assert.deepEqual(r.nav,[]);
 }
});
