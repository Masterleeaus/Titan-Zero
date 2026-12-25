import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthUnavailableError } from '../../client/src/lib/auth-transport.ts';
import { TWO_STEP_KEY, captureTwoStepGuestScope, clearTwoStep, closedAdminMessage, isTwoStepChallenge, persistTwoStepSession, postTwoStep,
  readTwoStep, readTwoStepTokenStrict, safeAuthErrorCode, startTwoStep, twoStepFailure, verifiedTwoStepSession, verifiedTwoStepSetup } from '../../client/src/lib/two-step.ts';

const challenge = { twoStepRequired:true, mode:'enrol', challengeToken:'a'.repeat(64), expiresIn:300 };
const session = { token:'synthetic-token', user:{id:'synthetic-user',role:'admin',name:'Synthetic',email:'synthetic@example.test'}, expiresIn:900 };
const backups = Array.from({length:10}, (_,i)=>'AAAAA-AAAA'+'ABCDEFGHJK'[i]);
const secret = 'A'.repeat(32);

test('only known forbidden admin key code gives fixed actionable wording', () => {
  assert.match(closedAdminMessage(403,safeAuthErrorCode({code:'TWO_STEP_UNAVAILABLE',error:'arbitrary proxy secret'})), /restore the configured encryption key/);
  assert.equal(closedAdminMessage(401,'TWO_STEP_UNAVAILABLE'),undefined);
  assert.equal(closedAdminMessage(403,'untrusted'),undefined);
  assert.equal(safeAuthErrorCode({code:{nested:'TWO_STEP_UNAVAILABLE'}}),undefined);
  assert.equal(safeAuthErrorCode({code:'untrusted-body-marker'}),undefined);
  const unavailable = twoStepFailure(503,{code:'TWO_STEP_SETUP_UNAVAILABLE',error:'unsafe arbitrary'});
  assert.match(unavailable.message,/original encryption key/);
  assert.doesNotMatch(unavailable.message,/unsafe arbitrary/);
  assert.match(twoStepFailure(503,{code:'TWO_STEP_CODES_UNAVAILABLE'}).message,/backup codes/);
  assert.equal(twoStepFailure(401,{code:'TWO_STEP_CHALLENGE_INVALID'}).expired,true);
  assert.doesNotMatch(twoStepFailure(500,{error:'private error'}).message,/private error/);
});

test('challenge shape and durable tab handoff fail closed', () => {
  assert.equal(isTwoStepChallenge(challenge),true);
  for(const invalid of [{...challenge,challengeToken:''},{...challenge,expiresIn:NaN},{...challenge,expiresIn:301},{...challenge,expiresIn:0},{...challenge,mode:'admin'}]) assert.equal(isTwoStepChallenge(invalid),false);
  const priorStorage=globalThis.sessionStorage,priorWindow=globalThis.window;
  try {
    const values=new Map();
    globalThis.sessionStorage={setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)??null};
    globalThis.window={location:{href:'/login'}};
    startTwoStep(challenge);
    assert.equal(globalThis.window.location.href,'/two-step');
    assert.deepEqual(readTwoStep(),{mode:'enrol',challengeToken:challenge.challengeToken});
    values.set(TWO_STEP_KEY, JSON.stringify({mode:'enrol',challengeToken:challenge.challengeToken,expiresAt:Infinity}));
    assert.equal(readTwoStep(),null);
    globalThis.window.location.href='/login';
    globalThis.sessionStorage={setItem(){throw Error('blocked');},getItem:()=>null};
    assert.throws(()=>startTwoStep(challenge),AuthUnavailableError);
    assert.equal(globalThis.window.location.href,'/login');
    globalThis.sessionStorage={setItem(){},getItem:()=>null};
    assert.throws(()=>startTwoStep(challenge),AuthUnavailableError);
  } finally {
    if(priorStorage===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=priorStorage;
    if(priorWindow===undefined)delete globalThis.window;else globalThis.window=priorWindow;
  }
});

test('setup URI must be authenticator-only and match its returned base32 key', () => {
  const safe={secret,otpauthUrl:'otpauth://totp/Synthetic?secret='+secret+'&issuer=Titan'};
  assert.deepEqual(verifiedTwoStepSetup(safe),safe);
  for(const invalid of [
    {...safe,otpauthUrl:'javascript:alert(1)'},
    {...safe,otpauthUrl:'https://example.invalid/?secret='+secret},
    {...safe,otpauthUrl:'otpauth://totp/Synthetic?secret='+'B'.repeat(32)},
    {...safe,otpauthUrl:safe.otpauthUrl+'&secret='+secret},
    {...safe,secret:'wrong'},
  ])assert.throws(()=>verifiedTwoStepSetup(invalid),AuthUnavailableError);
});

test('only well-formed verified sessions and complete unique enrolment backup codes are accepted', () => {
  assert.deepEqual(verifiedTwoStepSession(session),session);
  assert.deepEqual(verifiedTwoStepSession({...session,backupCodes:backups},true).backupCodes,backups);
  for(const invalid of [{...session,twoStepRequired:true},{...session,token:''},{...session,user:null},{...session,user:{id:'',role:'admin'}},{...session,expiresIn:0},null])assert.throws(()=>verifiedTwoStepSession(invalid),AuthUnavailableError);
  assert.throws(()=>verifiedTwoStepSession(session,true),AuthUnavailableError);
  assert.throws(()=>verifiedTwoStepSession({...session,backupCodes:Array(10).fill(backups[0])},true),AuthUnavailableError);
  assert.throws(()=>verifiedTwoStepSession({...session,backupCodes:backups}),AuthUnavailableError);
});

test('storage failure never counts as completed and retry uses the same in-memory session', () => {
  let writes=0;
  const scope={native:null,team:null,user:null,expiry:null,activity:null,teamMember:null,teamData:null,teamPermissions:null};
  const committed={...scope,native:session.token};
  const storage={persistGuestNativeLogin(token,user,expiresIn,snapshot){assert.equal(token,session.token);assert.equal(user,session.user);assert.equal(expiresIn,900);assert.equal(snapshot,scope);return ++writes===2?committed:null;}};
  assert.equal(persistTwoStepSession(session,storage,scope),null);
  assert.deepEqual(persistTwoStepSession(session,storage,scope),committed);
  assert.equal(writes,2);
});
test('guest capture refuses active or unreadable native/team storage', () => {
  const scope={native:null,team:null,user:null,expiry:null,activity:null,teamMember:null,teamData:null,teamPermissions:null};
  assert.equal(captureTwoStepGuestScope({captureNativeLoginState:()=>scope}),scope);
  for(const key of ['native','team'])assert.equal(captureTwoStepGuestScope({captureNativeLoginState:()=>({...scope,[key]:'existing'})}),null);
  assert.equal(captureTwoStepGuestScope({captureNativeLoginState(){throw Error('unreadable');}}),null);
});
test('strict challenge token distinguishes absence, unreadable storage and a different stored challenge', () => {
  const prior=globalThis.sessionStorage,values=new Map();let unreadable=false,blockedRemove=false,removes=0;
  try {
    globalThis.sessionStorage={getItem(k){if(unreadable)throw Error('unreadable');return values.get(k)??null;},removeItem(k){if(blockedRemove)throw Error('blocked');removes++;values.delete(k);}};
    assert.equal(readTwoStepTokenStrict(),null);
    const expired=JSON.stringify({mode:'verify',challengeToken:challenge.challengeToken,expiresAt:0});
    values.set(TWO_STEP_KEY,expired);
    assert.equal(readTwoStep(),null);assert.equal(readTwoStepTokenStrict(),challenge.challengeToken);
    assert.equal(clearTwoStep('b'.repeat(64)),false);assert.equal(values.get(TWO_STEP_KEY),expired);assert.equal(removes,0);
    unreadable=true;assert.throws(readTwoStepTokenStrict,AuthUnavailableError);assert.equal(clearTwoStep(challenge.challengeToken),false);assert.equal(removes,0);unreadable=false;
    values.set(TWO_STEP_KEY,'malformed');assert.throws(readTwoStepTokenStrict,AuthUnavailableError);assert.equal(clearTwoStep(challenge.challengeToken),false);assert.equal(removes,0);
    values.set(TWO_STEP_KEY,expired);blockedRemove=true;assert.equal(clearTwoStep(challenge.challengeToken),false);assert.equal(values.get(TWO_STEP_KEY),expired);
    blockedRemove=false;assert.equal(clearTwoStep(challenge.challengeToken),true);assert.equal(readTwoStepTokenStrict(),null);assert.equal(removes,1);
  } finally { if(prior===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=prior; }
});

test('held two-step headers and body settle at a finite deadline with no automatic retry', async () => {
  for(const mode of ['headers','body']) {
    let calls=0,signal;
    await assert.rejects(postTwoStep('/api/auth/two-step/verify',{challengeToken:challenge.challengeToken,code:'123456'},async(_path,init)=>{
      calls++;signal=init.signal;
      return mode==='headers'?new Promise(()=>{}):{ok:true,status:200,json:()=>new Promise(()=>{})};
    },20),AuthUnavailableError);
    assert.equal(calls,1);
    assert.equal(signal.aborted,true);
  }
  const failure=await postTwoStep('/api/auth/two-step/verify',{},async()=>new Response('arbitrary non-JSON',{status:503}),50);
  assert.equal(failure.body,null);
  assert.equal(failure.status,503);
});
