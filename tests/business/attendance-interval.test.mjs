import test from 'node:test';
import assert from 'node:assert/strict';
import {instant,interval,windowRange,overlap,elapsedSeconds} from '../../shared/attendance/interval.mjs';
test('explicit offset and DST transitions measure real elapsed time',()=>{
 const a='2026-10-04T01:30:00+10:00',b='2026-10-04T03:30:00+11:00';
 assert.equal(elapsedSeconds(a,b,{from:a,to:b}),3600);
 assert.equal(instant(a).toISOString(),'2026-10-03T15:30:00.000Z');
});
test('reject ambiguous, invalid dates and future corrections',()=>{
 for(const bad of ['2026-02-30T00:00:00Z','2026-12-19T00:00:00','2026-12-19T24:00:00Z','not-a-date'])assert.throws(()=>instant(bad));
 assert.throws(()=>interval('2026-12-19T01:00:00Z','2026-12-19T02:00:00Z','2026-12-19T01:30:00Z'));
 assert.throws(()=>windowRange('2026-01-01T00:00:00Z','2026-03-01T00:00:00Z'));
});
test('adjacent sessions do not overlap; export clips to the selected period',()=>{
 const a='2026-12-19T00:00:00Z',b='2026-12-19T01:00:00Z',c='2026-12-19T02:00:00Z';
 assert.equal(overlap(a,b,b,c),false);assert.equal(overlap(a,c,b,c),true);
 assert.equal(elapsedSeconds(a,c,{from:b,to:c}),3600);
});

