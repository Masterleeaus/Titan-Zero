import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseAutonomyProgress} from '../../shared/earned-autonomy-dashboard.ts';
const row={id:'scope1',domain:'jobs',action:'jobs.completion_review',risk:'low',policyRevision:'p1',status:'supervised',
 observedDays:12,verifiedOutputs:8,historicalOutputs:10,contradictedOutputs:1,calibration:'not_assessed'};
const view={companyId:'company-a',state:'available',rows:[row],truncated:false,requiredOutputs:20,requiredDays:30,authorityGranted:false};
test('progress is tenant-bound, advisory and strictly validated',()=>{
 assert.deepEqual(parseAutonomyProgress(view,'company-a'),view);
 for(const bad of [{...view,companyId:'b'},{...view,authorityGranted:true},{...view,requiredOutputs:1},{...view,rows:[row,row]},
  {...view,rows:[{...row,status:'qualified_for_review'}]},{...view,rows:[{...row,verifiedOutputs:11}]},{...view,state:'unavailable'}])
  assert.throws(()=>parseAutonomyProgress(bad,'company-a'));
 assert.deepEqual(parseAutonomyProgress({...view,state:'unavailable',rows:[]},'company-a').rows,[]);
});
test('owner card is mounted on existing approvals and scoped to company and actor',()=>{
 const page=readFileSync(new URL('../../client/src/pages/Approvals.tsx',import.meta.url),'utf8');
 const card=readFileSync(new URL('../../client/src/components/approvals/AutonomyProgressCard.tsx',import.meta.url),'utf8');
 assert.match(page,/<AutonomyProgressCard \/>/);
 assert.match(card,/c\.role==='owner'/);
 assert.match(card,/autonomyProgressKey\(companyId,actorId\)/);
 assert.match(card,/expectedCompanyId:companyId,expectedActorId:actorId/);
 assert.match(card,/verify\(\);return data/);
});

// #489: a grant offer only with qualified evidence and no current grant; a current grant within its limits.
test('grant offers and current grants are strictly validated',()=>{
 const qualified={...row,status:'qualified_for_review',observedDays:31,verifiedOutputs:20,historicalOutputs:20};
 const offer={snapshotDigest:'a'.repeat(64),constraintsDigest:'b'.repeat(64),maxActions:50,maxDays:30};
 const grant={grantId:'team-grant-1',expiresAt:'2027-01-22T00:00:00.000Z',maxActions:50,usedActions:3};
 assert.deepEqual(parseAutonomyProgress({...view,rows:[{...qualified,offer}]},'company-a').rows[0].offer,offer);
 assert.deepEqual(parseAutonomyProgress({...view,rows:[{...row,grant}]},'company-a').rows[0].grant,grant);
 for(const bad of [{...row,offer},{...qualified,offer,grant},{...qualified,offer:{...offer,snapshotDigest:'x'}},{...qualified,offer:{...offer,maxDays:0}},
  {...row,grant:{...grant,usedActions:51}},{...row,grant:{...grant,expiresAt:'soon'}},{...row,grant:{...grant,grantId:'bad id'}}])
  assert.throws(()=>parseAutonomyProgress({...view,rows:[bad]},'company-a'));
 const card=readFileSync(new URL('../../client/src/components/approvals/AutonomyProgressCard.tsx',import.meta.url),'utf8');
 assert.match(card,/grantAutonomy\(row,scope\)/);assert.match(card,/revokeAutonomy\(row,scope\)/);
 assert.match(card,/invalidateQueries\(\{queryKey:autonomyProgressKey\(companyId,actorId\)\}\)/);
});
