import test from 'node:test';
import assert from 'node:assert/strict';
import {jobWorkload} from '../../server/modules/business/job-workload.mjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const co=id(1),job=id(2),staff=id(3);
const start=new Date('2026-12-19T00:00:00Z');
const visit=(n,status='scheduled',assignedUserId=staff,minutes=60)=>({id:id(n),companyId:co,workOrderId:job,status,assignedUserId,scheduledStart:start,scheduledEnd:new Date(start.getTime()+minutes*60000)});
test('outstanding demand counts assigned and unassigned visits, not historical visits',()=>{
 const result=jobWorkload(co,job,[visit(4),visit(5,'arrived',staff,30),visit(6,'in_progress',null,45),visit(7,'completed'),visit(8,'cancelled')]);
 assert.deepEqual(result,{assignedVisits:2,unassignedVisits:1,assignedStaffCount:1,invalidIntervals:0,assignedScheduledMinutes:90,unassignedScheduledMinutes:45,totalScheduledMinutes:135});
});
test('no outstanding visits is zero demand, not inferred capacity',()=>{
 assert.deepEqual(jobWorkload(co,job,[]),{assignedVisits:0,unassignedVisits:0,assignedStaffCount:0,invalidIntervals:0,assignedScheduledMinutes:0,unassignedScheduledMinutes:0,totalScheduledMinutes:0});
});
test('malformed or reversed outstanding timestamps withhold minutes, retain counts',()=>{
 for(const row of [visit(4,'scheduled',staff,-1),{...visit(4),scheduledStart:null},{...visit(4),scheduledEnd:new Date(NaN)}]){
  const v=jobWorkload(co,job,[row,visit(5,'scheduled',null,30)]);
  assert.equal(v.invalidIntervals,1);assert.equal(v.assignedVisits,1);assert.equal(v.unassignedVisits,1);
  assert.equal(v.assignedScheduledMinutes,null);assert.equal(v.unassignedScheduledMinutes,null);assert.equal(v.totalScheduledMinutes,null);
 }
});
test('cross-tenant, cross-job, duplicate and invalid states fail closed',()=>{
 for(const rows of [[{...visit(4),companyId:id(9)}],[{...visit(4),workOrderId:id(9)}],[visit(4),visit(4)],[visit(4,'unknown')],[visit(4,'scheduled','bogus')]])assert.throws(()=>jobWorkload(co,job,rows),/Invalid workload/);
});
test('elapsed minutes are exact across timezone offsets; no per-visit rounding',()=>{
 const row={...visit(4),scheduledStart:new Date('2026-10-04T01:30:00+10:00'),scheduledEnd:new Date('2026-10-04T03:30:30+11:00')};
 assert.equal(jobWorkload(co,job,[row]).totalScheduledMinutes,60.5);
});
