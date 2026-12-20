import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceIdentity} from '../../server/modules/business/attendance/identity.mjs';
const co='00000000-0000-4000-8000-000000000001';
const db=(...roles)=>({query:async()=>({rows:[{role:roles.shift()}]})});
test('member can use own attendance, never another account',async()=>{
 assert.equal((await attendanceIdentity(db('member'),co,'alice')).canManage,false);
 await assert.rejects(attendanceIdentity(db('member'),co,'alice','bob',true),/permission/);
 await assert.rejects(attendanceIdentity(db('owner'),co,'alice','bob'),/permission/);
});
test('manager requires current active target membership',async()=>{
 assert.equal((await attendanceIdentity(db('admin','member'),co,'alice','bob',true)).staffId,'bob');
 await assert.rejects(attendanceIdentity(db('owner',null),co,'alice','bob',true),/permission/);
 await assert.rejects(attendanceIdentity(db(null),co,'alice'),/permission/);
});

