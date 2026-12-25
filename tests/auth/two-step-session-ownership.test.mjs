import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {register} from 'tsx/esm/api';

register();
const values=new Map(),sessions=new Map();
let onRead=null,onWrite=null,onSessionRead=null,onSessionRemove=null,writes=[],nav=[];
const localStorage={
 getItem(k){onRead?.(k);return values.get(k)??null;},
 setItem(k,v){onWrite?.(k,String(v));writes.push(['set',k]);values.set(k,String(v));},
 removeItem(k){onWrite?.(k,null);writes.push(['remove',k]);values.delete(k);},
};
globalThis.window={localStorage,location:{search:'',set href(v){nav.push(v);}}};
globalThis.localStorage=localStorage;
globalThis.sessionStorage={
 getItem(k){onSessionRead?.(k);return sessions.get(k)??null;},
 setItem(k,v){sessions.set(k,String(v));},
 removeItem(k){onSessionRemove?.(k);sessions.delete(k);},
};
const {AuthStorage}=await import('../../client/src/lib/auth-storage.ts');
const {AuthUnavailableError}=await import('../../client/src/lib/auth-transport.ts');
const twoStep=await import('../../client/src/lib/two-step.ts');
const {TWO_STEP_KEY}=twoStep;
const source=readFileSync(new URL('../../client/src/pages/TwoStepSignIn.tsx',import.meta.url),'utf8');
const begin=source.indexOf('  const blockScope ='),end=source.indexOf('  if (!challenge)',begin);
const runBegin=source.indexOf('  const run ='),runEnd=source.indexOf('  const codeField',runBegin);
assert.ok(begin>=0&&end>begin&&runBegin>=0&&runEnd>runBegin);
const handler=stripTypeScriptTypes(source.slice(begin,end)+source.slice(runBegin,runEnd))+'\n({signIn,verify,startEnrol,finishEnrol})';
const token='a'.repeat(64),newToken='b'.repeat(64);
const session={token:'mfa-candidate',user:{id:'admin-fixture',name:'Fixture',email:'fixture@example.invalid',role:'admin'},expiresIn:900};
const enrolled={...session,backupCodes:'ABCDEFGHJK'.split('').map(c=>c+'BCDE-FGHJK')};
const setup={secret:'A'.repeat(32),otpauthUrl:'otpauth://totp/Fixture?secret='+'A'.repeat(32)};
const good=async()=>({ok:true,status:200,body:session});
function challenge(v=token,mode='verify'){
 sessions.set(TWO_STEP_KEY,JSON.stringify({mode,challengeToken:v,expiresAt:Date.now()+300000}));
}
function seed(mode='verify'){
 values.clear();sessions.clear();onRead=onWrite=onSessionRead=onSessionRemove=null;writes=[];nav=[];challenge(token,mode);
}
function harness(postTwoStep=good){
 const scope=twoStep.captureTwoStepGuestScope(AuthStorage),challenge=twoStep.readTwoStep();
 const invalidScope={current:!scope},consumedChallenge={current:false},mounted={current:true},events=[];
 const ctx={...twoStep,scope,challenge,invalidScope,consumedChallenge,mounted,AuthStorage,AuthUnavailableError,scopeMessage:'scope changed',
  setScopeBlocked:v=>events.push(['blocked',v]),setError:v=>events.push(['error',v]),setFinished:v=>events.push(['finished',v]),
  setBusy:v=>events.push(['busy',v]),setSetup:v=>events.push(['setup',v]),window,postTwoStep,code:'123456',
  inFlight:{current:false},continueFrontDeskIntent:()=>'/login'};
 return {...runInNewContext(handler,ctx),events,mounted,invalidScope,consumedChallenge};
}
function deferred(){let release;const promise=new Promise(r=>release=r);return{promise,release};}
test('actual verify persists native token last, clears owned challenge and signs in',async()=>{
 seed();let requests=0;const h=harness(async(path,body)=>{
  requests++;assert.equal(path,'/api/auth/two-step/verify');assert.equal(body.challengeToken,token);assert.equal(body.code,'123456');return good();
 });
 await h.verify();assert.equal(requests,1);assert.deepEqual(nav,['/admin']);assert.equal(values.get('auth_token'),session.token);
 assert.deepEqual(writes.map(w=>w[1]),['user','token_expiry','last_activity','auth_token']);
 assert.equal(sessions.has(TWO_STEP_KEY),false);
});
test('existing or inaccessible native/team scope cannot dispatch MFA',async()=>{
 for(const key of ['auth_token','team_member_token']){
  for(const hidden of [false,true]){
   seed();values.set(key,'winner');
   if(hidden)onRead=k=>{if(k===key)throw Error('fixture read refusal');};
   let requests=0;await harness(async()=>{requests++;return good();}).verify();
   assert.equal(requests,0);assert.equal(values.get(key),'winner');assert.equal(writes.length,0);assert.deepEqual(nav,[]);
  }
 }
});
test('held verify reply cannot replace native/team/partial winner or newer challenge; unmount suppresses completion',async()=>{
 for(const change of ['native','team','partial','challenge','unmount']){
  seed();const began=deferred(),held=deferred();
  const h=harness(()=>{began.release();return held.promise;});const pending=h.verify();await began.promise;
  if(change==='native')values.set('auth_token','winner');
  if(change==='team')values.set('team_member_token','winner');
  if(change==='partial')values.set('user','winner');
  if(change==='challenge')challenge(newToken);
  if(change==='unmount')h.mounted.current=false;
  held.release({ok:true,status:200,body:session});await pending;
  assert.equal(writes.length,0);assert.deepEqual(nav,[]);
  if(change==='challenge')assert.equal(twoStep.readTwoStepTokenStrict(),newToken);
 }
});
test('owned partial native save rolls back and explicit retry succeeds; competing winner is never cleared',async()=>{
 seed();values.set('user','old-user');const h=harness();let failed=false;
 onWrite=k=>{if(k==='token_expiry'&&!failed){failed=true;throw Error('fixture write refusal');}};
 await h.verify();assert.equal(values.get('user'),'old-user');assert.equal(values.has('auth_token'),false);assert.equal(h.invalidScope.current,false);assert.deepEqual(nav,[]);
 onWrite=null;h.signIn(session);assert.equal(values.get('auth_token'),session.token);assert.deepEqual(nav,['/admin']);
 seed();const replaced=harness();onWrite=k=>{if(k==='token_expiry'){values.set('auth_token','winner');values.set('user','winner-user');throw Error('fixture replacement');}};
 await replaced.verify();assert.equal(values.get('auth_token'),'winner');assert.equal(values.get('user'),'winner-user');assert.equal(replaced.invalidScope.current,true);assert.deepEqual(nav,[]);
});
test('consumed retry refuses hidden or malformed newer challenge and never assumes unreadable means absent',async()=>{
 for(const kind of ['unreadable','malformed','changed']){
  seed();const h=harness();let failed=false;
  onWrite=k=>{if(k==='token_expiry'&&!failed){failed=true;throw Error('fixture write refusal');}};
  await h.verify();assert.equal(h.invalidScope.current,false);assert.equal(sessions.has(TWO_STEP_KEY),false);
  if(kind==='malformed')sessions.set(TWO_STEP_KEY,'malformed');else challenge(newToken);
  if(kind==='unreadable')onSessionRead=k=>{if(k===TWO_STEP_KEY)throw Error('fixture read refusal');};
  onWrite=null;const before=sessions.get(TWO_STEP_KEY),count=writes.length;h.signIn(session);
  assert.equal(h.invalidScope.current,true);assert.equal(sessions.get(TWO_STEP_KEY),before);assert.equal(writes.length,count);assert.deepEqual(nav,[]);
 }
});
test('known old challenge removal failure permits retry; replacement immediately after clear denies native persistence',async()=>{
 seed();const h=harness();let failed=false;
 onSessionRemove=k=>{if(k===TWO_STEP_KEY&&!failed){failed=true;throw Error('fixture remove refusal');}};
 await h.verify();assert.equal(writes.length,0);assert.equal(twoStep.readTwoStepTokenStrict(),token);assert.equal(h.invalidScope.current,false);assert.deepEqual(nav,[]);
 onSessionRemove=null;h.signIn(session);assert.equal(values.get('auth_token'),session.token);assert.deepEqual(nav,['/admin']);
 seed();let removed=false,reads=0;
 onSessionRemove=k=>{if(k===TWO_STEP_KEY)removed=true;};
 onSessionRead=k=>{if(k===TWO_STEP_KEY&&removed&&++reads===2)challenge(newToken);};
 const replaced=harness();await replaced.verify();assert.equal(writes.length,0);assert.equal(twoStep.readTwoStepTokenStrict(),newToken);assert.equal(replaced.invalidScope.current,true);assert.deepEqual(nav,[]);
});
test('post-persistence native or challenge replacement blocks navigation without clearing winner',async()=>{
 for(const kind of ['native','challenge']){
  seed();onSessionRead=k=>{if(k==='pendingInviteToken'){
   if(kind==='native'){values.set('auth_token','winner');values.set('user','winner-user');}else challenge(newToken);
  }};
  await harness().verify();assert.deepEqual(nav,[]);
  if(kind==='native'){assert.equal(values.get('auth_token'),'winner');assert.equal(values.get('user'),'winner-user');}
  else assert.equal(twoStep.readTwoStepTokenStrict(),newToken);
 }
});
test('stale enrol setup is ignored, completed enrol backup codes remain visible while stale save is blocked',async()=>{
 seed('enrol');const started=deferred(),held=deferred(),start=harness(()=>{started.release();return held.promise;});
 const pending=start.startEnrol();await started.promise;values.set('auth_token','winner');held.release({ok:true,status:200,body:setup});await pending;
 assert.ok(!start.events.some(([k])=>k==='setup'));assert.equal(writes.length,0);assert.deepEqual(nav,[]);
 seed('enrol');const began=deferred(),finished=deferred(),stale=harness(()=>{began.release();return finished.promise;});
 const p=stale.finishEnrol();await began.promise;values.set('team_member_token','winner');finished.release({ok:true,status:200,body:enrolled});await p;
 assert.ok(stale.events.some(([k,v])=>k==='finished'&&v.backupCodes.length===10));assert.equal(stale.invalidScope.current,true);
 stale.signIn(enrolled);assert.equal(writes.length,0);assert.deepEqual(nav,[]);
 seed('enrol');const valid=harness(async()=>({ok:true,status:200,body:enrolled}));await valid.finishEnrol();
 assert.ok(valid.events.some(([k,v])=>k==='finished'&&v.backupCodes.length===10));assert.equal(writes.length,0);assert.deepEqual(nav,[]);
 valid.signIn(enrolled);assert.deepEqual(nav,['/admin']);assert.equal(values.get('auth_token'),session.token);
});
