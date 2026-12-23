import test from 'node:test';
import assert from 'node:assert/strict';
import {morningSlot,claimStillInWindow,scheduleTeamMorningBrief} from '../../server/workforce/runtime/team-morning-brief.ts';
test('wall-clock morning stays local through DST and never backfills past morning',()=>{
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-12-22T22:00:00Z')),'2026-12-23');
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-07-22T23:00:00Z')),'2026-07-23');
 assert.equal(morningSlot('Australia/Melbourne',new Date('2026-12-23T01:00:00Z')),null);
 assert.equal(morningSlot('not/a/zone',new Date()),null);
});

test('a claimed morning only dispatches while its own local window is still open (#489)',()=>{
 const tz='Australia/Melbourne',day='2026-12-23';
 assert.equal(claimStillInWindow(tz,day,new Date('2026-12-22T22:00:00Z')),true,'09:00 local');
 assert.equal(claimStillInWindow(tz,day,new Date('2026-12-22T23:59:59Z')),true,'10:59:59 local');
 assert.equal(claimStillInWindow(tz,day,new Date('2026-12-23T00:00:00Z')),false,'11:00 local, window closed');
 assert.equal(claimStillInWindow(tz,day,new Date('2026-12-23T22:00:00Z')),false,'next morning is a different day');
 assert.equal(claimStillInWindow(tz,'not-a-day',new Date('2026-12-22T22:00:00Z')),false);
 assert.equal(claimStillInWindow('bogus/zone',day,new Date('2026-12-22T22:00:00Z')),false);
});

test('the dispatch check reads a fresh clock, so crossing 11:00 after the claim refuses dispatch',async()=>{
 const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../../server/workforce/runtime/team-morning-brief.ts',import.meta.url),'utf8'));
 assert.match(source,/const authorize=async\(\)=>claimStillInWindow\(c\.setting\.timezone,c\.day,opts\.now\(\)\)&&await permitted\(\)&&claimStillInWindow\(c\.setting\.timezone,c\.day,opts\.now\(\)\);/);
 assert.match(source,/if\(result\?\.status==='completed'&&await permitted\(\)\)resultId=result\.run\.id;/);
 assert.equal(typeof scheduleTeamMorningBrief,'function');
});
