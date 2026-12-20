import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceExport} from '../../server/modules/business/attendance/export.mjs';
const co='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const i={companyId:co,staffId:'staff',actorId:'manager',canManage:true};
const from='2026-12-19T00:00:00Z',to='2026-12-19T02:00:00Z';
const row={id,companyId:co,staffId:'staff',clockInAt:'2026-12-18T23:00:00Z',clockOutAt:'2026-12-19T01:00:00Z',voidedAt:null,version:1};
const db=(rows)=>({query:async sql=>({rows:sql.includes('clock_timestamp')?[{now:new Date('2026-12-19T03:00:00Z')}]:sql.includes('FROM public.staff_attendance_sessions')?rows:[]})});
test('verified closed intervals clip to range and do not calculate payroll',async()=>{
 const r=await attendanceExport(db([row]),i,from,to,true);
 assert.equal(r.totalElapsedSeconds,3600);assert.equal(r.payrollCalculated,false);
});
test('open or overlapping records and unconfirmed export fail closed',async()=>{
 await assert.rejects(attendanceExport(db([{...row,clockOutAt:null}]),i,from,to,true),/reconcile/);
 await assert.rejects(attendanceExport(db([row,{...row,id:co}]),i,from,to,true),/reconcile/);
 await assert.rejects(attendanceExport(db([]),i,from,to,false),/permission/);
});

