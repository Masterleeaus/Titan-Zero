import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dispatchPreviewPath,validatedDispatchCandidate} from '../../client/src/lib/visit-dispatch-preview.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',J='33333333-3333-4333-8333-333333333333',V='44444444-4444-4444-8444-444444444444',U='55555555-5555-4555-8555-555555555555';
const scope={companyId:A,jobId:J,visitId:V,staffId:U,scheduledStart:'2030-01-01T00:00:00Z',scheduledEnd:'2030-01-01T01:00:00Z',offset:0};
const candidate={companyId:A,id:U,availability:'review_required',reasons:['travel_evidence_missing'],travelGaps:[{direction:'next',gapMinutes:0,siteRelation:'different_recorded_property',readiness:'travel_evidence_missing'}]};
const data={companyId:A,jobId:J,visitId:V,scheduledStart:scope.scheduledStart,scheduledEnd:scope.scheduledEnd,offset:0,limit:100,proposalOnly:true,grantsAuthority:false,travelHorizonMinutes:1440,travelDurationsVerified:false,checkedScope:'active_visits_staff_hours_time_off_confirmed_bookings_and_live_staffed_holds',rows:[candidate]};
test('selected preview request and projection are scoped',()=>{
 assert.match(dispatchPreviewPath(scope,' A&B '),/search=A%26B&limit=100&offset=0$/);
 assert.deepEqual(validatedDispatchCandidate(data,scope),{id:U,availability:candidate.availability,reasons:candidate.reasons,travelGaps:candidate.travelGaps});
});
test('foreign, stale, authority-bearing, invalid or missing data cannot be rendered',()=>{
 for(const bad of [{...data,companyId:B},{...data,visitId:B},{...data,scheduledEnd:'2030-01-01T02:00:00Z'},{...data,offset:100},{...data,grantsAuthority:true},{...data,travelDurationsVerified:true},{...data,rows:[]},{...data,rows:[candidate,{...candidate,companyId:B}]},{...data,rows:[{...candidate,reasons:['fake']}]},{...data,rows:[{...candidate,availability:'blocked'}]},{...data,rows:[{...candidate,travelGaps:[]}]}]){
   assert.throws(()=>validatedDispatchCandidate(bad,scope));
 }
 assert.throws(()=>dispatchPreviewPath({...scope,offset:-1},''));
});
test('Jobs mounts explicit advisory preview with scoped query, not an assignment action',()=>{
 const page=readFileSync(new URL('../../client/src/pages/BusinessJobsPage.tsx',import.meta.url),'utf8');
 assert.match(page,/<DispatchPreviewPanel key=/);
 assert.match(page,/enabled:false,retry:false,staleTime:0,gcTime:0/);
 assert.match(page,/expectedCompanyId:scope.companyId,expectedActorId:scope.actorId/);
 assert.match(page,/setRequested\(true\);void query.refetch\(\)/);
 assert.match(page,/Advisory only/);
 assert.match(page,/selectedStaffAssignment\(staffRows,userId\)/);
});
