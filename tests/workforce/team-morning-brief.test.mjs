import test from 'node:test';
import assert from 'node:assert/strict';
import {morningSlot} from '../../server/workforce/runtime/team-morning-brief.ts';
test('wall-clock morning stays local through DST and never backfills past morning',()=>{
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-12-22T22:00:00Z')),'2026-12-23');
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-07-22T23:00:00Z')),'2026-07-23');
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-12-23T01:00:00Z')),null);
 assert.equal(morningSlot('not/a/zone',new Date()),null);
});
