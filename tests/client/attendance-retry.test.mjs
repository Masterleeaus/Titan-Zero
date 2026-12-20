import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceRetryKey,readClockAttempt,saveClockAttempt,clearClockAttempt,executeClockAttempt} from '../../client/src/lib/attendance-retry.ts';
const co='10000000-0000-4000-8000-000000000001',key='10000000-0000-4000-8000-000000000002',session='10000000-0000-4000-8000-000000000003';
const scope={companyId:co,actorId:'staff'};
const a={path:'/clock-in',body:{commandId:key}},b={path:'/clock-out',body:{commandId:key,sessionId:session,version:2}};
function memory(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
test('lost reply survives reload, exact retry clears only after verified receipt',async()=>{
 const s=memory();let calls=0;
 await assert.rejects(executeClockAttempt(scope,s,a,false,async()=>{calls++;throw Error('lost');}),/lost/);
 assert.deepEqual(readClockAttempt(scope,s),a);
 await assert.rejects(executeClockAttempt(scope,s,b,false,async()=>{calls++;}),/already pending/);
 assert.deepEqual(await executeClockAttempt(scope,s,a,true,async input=>{calls++;assert.deepEqual(input,a);return 'verified';}),{result:'verified',warning:null});
 assert.equal(calls,2);assert.equal(readClockAttempt(scope,s),null);
});
test('actor mismatch, stale retry, malformed payload and storage failures fail closed',async()=>{
 const s=memory();saveClockAttempt(scope,s,a);
 assert.throws(()=>readClockAttempt({...scope,actorId:'other'},s),/Another actor/);
 assert.throws(()=>clearClockAttempt(scope,s,b),/changed/);
 assert.throws(()=>saveClockAttempt(scope,s,{...a,body:{...a.body,reason:'private'}}));
 await assert.rejects(executeClockAttempt(scope,s,b,true,async()=>{throw Error('unexpected');}),/changed/);
 const broken={...memory(),setItem(){throw Error('quota');}};let sent=false;
 await assert.rejects(executeClockAttempt(scope,broken,a,false,async()=>{sent=true;}),/quota/);assert.equal(sent,false);
});
test('verified mutation with cleanup failure is reported accurately',async()=>{
 const s={...memory(),removeItem(){throw Error('blocked');}};
 const r=await executeClockAttempt(scope,s,b,false,async()=>({version:3}));
 assert.deepEqual(r.result,{version:3});assert.match(r.warning,/receipt verified/);assert.deepEqual(readClockAttempt(scope,s),b);
});
