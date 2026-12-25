import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { workspaceNativeActor } from '../../client/src/lib/workspace-company-request.ts';
const source=readFileSync(new URL('../../client/src/pages/AcceptInvitation.tsx',import.meta.url),'utf8');
const from=source.indexOf('  const accept ='),to=source.indexOf('  const current=currentNativeInviteSession();',from);
assert.ok(from>=0&&to>from);
const handler=stripTypeScriptTypes(source.slice(from,to))+'\naccept';
const token='a'.repeat(64),company='11111111-1111-1111-1111-111111111111',actorId='fixture-user',receiptKey='synthetic-hashed-outcome',valid={success:true,companyId:company,role:'member'};
const jwt='Bearer header.'+Buffer.from(JSON.stringify({userId:actorId})).toString('base64url')+'.fixture';
const original={actorId,native:'fixture-native',team:null,header:jwt};
async function scenario({marker=null,preflightChange=false,replyChange=false,blockClaim=false,blockJoined=false,blockCleanup=false,reply=valid,status=200,lost=false,double=false,unmount=false}={}){
 const memory=new Map([['pendingInviteToken',token]]);if(marker!==null)memory.set(receiptKey,marker);
 let current=original;const states=[],requests=[];
 const ctx={state:'idle',inFlight:{current:false},receiptKey,token,actorId,mounted:{current:true},uuid:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
 validInviteToken:v=>/^[0-9a-f]{64}$/.test(v),currentNativeInviteSession:()=>current,sameInviteSession:used=>current===used,setState:v=>states.push(v),
 sessionStorage:{getItem:k=>memory.get(k)??null,setItem(k,v){if(v==='unknown'&&blockClaim||v==='joined'&&blockJoined)throw Error('storage blocked');memory.set(k,v);},removeItem(k){if(blockCleanup)throw Error('storage blocked');memory.delete(k);}},
 clearPendingInvite(v){try{if(ctx.sessionStorage.getItem('pendingInviteToken')===v)ctx.sessionStorage.removeItem('pendingInviteToken');}catch{}},
 ensureValidToken:async()=>{if(preflightChange)current={...original,native:'different'};return true;},withAuthDeadline:fn=>fn(new AbortController().signal),
 fetch:async(url,opts)=>{requests.push({url,opts});if(lost)throw Error('fixture loss');return {ok:status===200,status,json:async()=>{if(replyChange)current={...original,actorId:'other-user'};if(unmount)ctx.mounted.current=false;return reply;}};}};
 const fn=runInNewContext(handler,ctx),pending=fn();if(double)await fn();await pending;
 assert.equal(ctx.inFlight.current,false);
 return {memory,states,requests,current};
}
test('native actor without current company may accept one invitation without switching',async()=>{
 assert.equal(workspaceNativeActor(jwt),actorId);
 const r=await scenario({double:true});
 assert.equal(r.requests.length,1);assert.equal(r.requests[0].url,'/api/invitations/accept');assert.equal(r.requests[0].opts.headers.Authorization,jwt);assert.deepEqual(JSON.parse(r.requests[0].opts.body),{token});
 assert.equal(r.memory.get(receiptKey),'joined');assert.equal(r.memory.has('pendingInviteToken'),false);assert.equal(r.states.at(-1),'joined');
});
test('preexisting outcome, changed session or failed recovery storage cannot dispatch',async()=>{
 for(const options of [{marker:'joined'},{marker:'unknown'},{preflightChange:true},{blockClaim:true}]){
 const r=await scenario(options);assert.equal(r.requests.length,0);}
});
test('confirmed membership remains truthful when marker or pending cleanup fails',async()=>{
 const r=await scenario({blockJoined:true,blockCleanup:true});assert.equal(r.requests.length,1);assert.equal(r.memory.get(receiptKey),'unknown');assert.equal(r.states.at(-1),'joined');
 const stale=await scenario({replyChange:true,unmount:true});assert.equal(stale.memory.get(receiptKey),'joined');assert.deepEqual(stale.states,['working']);assert.equal(stale.current.actorId,'other-user');
});
test('lost or malformed receipt is uncertain, never a second acceptance',async()=>{
 for(const options of [{reply:null},{reply:{}},{reply:{...valid,success:false}},{reply:{...valid,companyId:'not-a-company'}},{reply:{...valid,role:'owner'}},{lost:true},{status:410}]){
 const r=await scenario(options);assert.equal(r.requests.length,1);assert.equal(r.memory.get(receiptKey),'unknown');assert.equal(r.states.at(-1),'unknown');}
});
test('definite invited-email mismatch allows explicit correct-account sign-in without claiming acceptance',async()=>{
 const r=await scenario({status:403,reply:{code:'INVITATION_EMAIL_MISMATCH'}});assert.equal(r.requests.length,1);assert.equal(r.memory.has(receiptKey),false);assert.equal(r.memory.get('pendingInviteToken'),token);assert.equal(r.states.at(-1),'mismatch');
});
test('mounted component never implicitly switches sessions or retries invite',()=>{
 assert.doesNotMatch(source,/\/api\/auth\/switch-company|AuthStorage\.setToken|apiRequest\(/);
 assert.match(source,/disabled=\{state!=="idle"\}/);
 assert.match(source,/workspaceNativeActor\(header\)/);
 assert.match(source,/sessionStorage\.setItem\(receiptKey,"unknown"\)/);
 assert.match(source,/crypto\.subtle\.digest\("SHA-256"/);
});

test('definitely expired, invalid or revoked links are terminal without claiming joined',async()=>{
 for(const [status,code] of [[400,'INVALID_INVITATION'],[404,'INVITATION_NOT_FOUND'],[410,'INVITATION_EXPIRED'],[410,'INVITATION_REVOKED']]){
 const r=await scenario({status,reply:{code}});assert.equal(r.requests.length,1);assert.equal(r.memory.get(receiptKey),'invalid');assert.equal(r.states.at(-1),'invalid');}
 const used=await scenario({status:410,reply:{code:'INVITATION_USED'}});assert.equal(used.states.at(-1),'unknown');
});
test('native session helper rejects team, missing and timed-out tokens, but accepts no-company actor',()=>{
 const a=source.indexOf('function currentNativeInviteSession()'),b=source.indexOf('async function inviteKey',a);
 const code=stripTypeScriptTypes(source.slice(a,b))+'\ncurrentNativeInviteSession';
 for(const options of [{},{team:'fixture-team'},{native:null},{timedOut:true},{header:'Bearer unrelated'}]){
 const session={native:'fixture-native',team:null,timedOut:false,header:'Bearer fixture-native',...options};
 const ctx={AuthStorage:{getToken:()=>session.native,getTeamToken:()=>session.team,getAuthHeader:()=>session.header,isSessionTimedOut:()=>session.timedOut},workspaceNativeActor:()=>actorId};
 const f=runInNewContext(code,ctx);assert.equal(!!f(),Object.keys(options).length===0);
 }
});
