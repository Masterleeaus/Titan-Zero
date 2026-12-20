import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceCommand,commandFingerprint} from '../../server/modules/business/attendance/commands.mjs';
const co='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002',key='00000000-0000-4000-8000-000000000003';
const identity={companyId:co,staffId:'staff',actorId:'staff',canManage:false};
const after={id,companyId:co,staffId:'staff',clockInAt:'2026-12-19T00:00:00Z',clockOutAt:null,voidedAt:null,version:1};
test('exact command replay never applies mutation a second time',async()=>{
 const calls=[];const c={query:async(sql,args)=>{calls.push(sql);return {rows:sql.includes('SELECT fingerprint')?[{fingerprint:commandFingerprint('clock_in','staff',null),staff_id:'staff',action:'clock_in',after_state:after}]:[]};}};
 const r=await attendanceCommand(c,identity,key,'clock_in',null,()=>{throw Error('duplicate mutation');});
 assert.equal(r.replayed,true);assert.equal(calls.length,2);
 await assert.rejects(attendanceCommand(c,identity,key,'clock_out',[id,1],()=>{throw Error('duplicate mutation');}),/reconcile/);
});
test('first command stores append-only evidence after action',async()=>{
 const calls=[];const c={query:async(sql,args)=>{calls.push({sql,args});return {rows:sql.includes('clock_timestamp')?[{now:new Date('2026-12-19T00:00:00Z')}]:[]};}};
 const r=await attendanceCommand(c,identity,key,'clock_in',null,async()=>({before:null,after}));
 assert.equal(r.replayed,false);assert.match(calls.at(-1).sql,/INSERT INTO public.staff_attendance_events/);
 assert.equal(JSON.parse(calls.at(-1).args[9]).id,id);
});

