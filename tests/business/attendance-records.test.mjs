import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedRow,currentSession,ensureNoOverlap} from '../../server/modules/business/attendance/records.mjs';
const co='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002',staff='staff';
const row={id,companyId:co,staffId:staff,clockInAt:'2026-12-19T00:00:00Z',clockOutAt:null,voidedAt:null,version:1};
test('scope and version are verified before returning a record',()=>{
 assert.equal(checkedRow(row,co,staff).clockInAt,'2026-12-19T00:00:00.000Z');
 for(const bad of [{...row,staffId:'foreign'},{...row,version:0},{...row,clockOutAt:'2026-12-18T00:00:00Z'}])assert.throws(()=>checkedRow(bad,co,staff));
});
test('multiple current sessions and overlapping session reject',async()=>{
 const db={query:async()=>({rows:[row,row]})};
 await assert.rejects(currentSession(db,co,staff),/reconcile/);
 await assert.rejects(ensureNoOverlap(db,co,staff,new Date(),null),/reconcile/);
});

