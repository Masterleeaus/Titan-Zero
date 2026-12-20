import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceCsv} from '../../client/src/lib/attendance-csv.ts';
test('CSV exports raw elapsed and neutralizes formula cells',()=>{
 const d={kind:'raw_attendance_evidence',payrollCalculated:false,staffId:'=cmd',from:'2026-12-19T00:00:00Z',to:'2026-12-19T01:00:00Z',observedAt:'2026-12-19T02:00:00Z',sessions:[{id:'id',clockInAt:'in',clockOutAt:'out',elapsedSeconds:3600,version:1}]};
 const csv=evidenceCsv(d);assert.match(csv,/elapsed_seconds_in_period/);assert.ok(csv.includes('"\'=cmd"'));assert.ok(csv.includes('"3600"'));
 assert.throws(()=>evidenceCsv({...d,payrollCalculated:true}));
});

