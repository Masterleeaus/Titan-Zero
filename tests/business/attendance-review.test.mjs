import test from 'node:test';
import assert from 'node:assert/strict';
import {correctClock,voidClock} from '../../server/modules/business/attendance/review.mjs';
const co='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002',key='00000000-0000-4000-8000-000000000003';
const identity={companyId:co,staffId:'staff',actorId:'manager',canManage:false};
test('member corrections and voids denied before database calls',async()=>{
 const c={query:async()=>{throw Error('unexpected query');}};
 await assert.rejects(correctClock(c,identity,key,id,1,'2026-12-19T00:00:00Z','2026-12-19T01:00:00Z','fix'),/permission/);
 await assert.rejects(voidClock(c,identity,key,id,1,'fix'),/permission/);
});
test('manager requires reason and version',async()=>{
 const c={query:async()=>{throw Error('unexpected query');}};
 await assert.rejects(voidClock(c,{...identity,canManage:true},key,id,1,' '),/reason/);
 await assert.rejects(voidClock(c,{...identity,canManage:true},key,id,0,'fix'),/version/);
});

