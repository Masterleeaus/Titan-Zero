import test from 'node:test';
import assert from 'node:assert/strict';
import {attendancePeriod,localDateTime,elapsedLabel} from '../../client/src/lib/attendance-period.ts';
test('period converts exact browser-local inputs to canonical instants',()=>{
 const a=new Date(2026,11,19,8),b=new Date(2026,11,19,9);
 assert.deepEqual(attendancePeriod(localDateTime(a),localDateTime(b)),{from:a.toISOString(),to:b.toISOString()});
 assert.throws(()=>attendancePeriod('2026-02-30T08:00','2026-03-02T08:00'));
});
test('raw elapsed seconds are not rounded into payable hours',()=>assert.equal(elapsedLabel(3661),'1h 1m 1s'));

