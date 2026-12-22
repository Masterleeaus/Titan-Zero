import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildWorkerAvailabilityCapacityState} from '../../server/workforce/settings/starter-planning-source/source/titan-workforce/scheduling/worker-availability-capacity-state.mjs';
const root=new URL('../../',import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('server/workforce/settings/starter-planning-source/SOURCE-MANIFEST.json',root),'utf8'));
test('55 exact source blobs and no duplicate rebooking package',()=>{
 assert.equal(manifest.files.length,55);
 assert.equal(new Set(manifest.files.map(x=>x.destination)).size,55);
 assert.equal(manifest.excluded_rebooking.pr,1203);
 for(const f of manifest.files){
  assert.ok(!f.destination.includes('/rebooking/')&&!f.destination.includes('starter_rebooking_'));
  const bytes=readFileSync(new URL(f.destination,root));
  const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  assert.equal(sha,f.sha,f.destination);
  if(f.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
 }
});
test('availability and capacity projection never grants assignment authority',()=>{
 const company_id='company-a';
 const capacity_snapshot={company_id,worker_capacity:[{company_id,worker_id:'a',state:'NORMAL',capacity_units:8,demand_units:3},{company_id,worker_id:'b',state:'OVERLOADED',capacity_units:8,demand_units:10},{company_id,worker_id:'c',state:'NORMAL',capacity_units:8,demand_units:0}]};
 const availability=[{company_id,worker_id:'a',state:'AVAILABLE'},{company_id,worker_id:'b',state:'AVAILABLE'}];
 const p=buildWorkerAvailabilityCapacityState({company_id,capacity_snapshot,availability});
 assert.equal(p.summary.workers_eligible,1);assert.equal(p.summary.workers_unknown_availability,1);
 assert.equal(p.workers[0].eligible_for_scheduling_proposal,true);
 assert.equal(p.workers[1].eligible_for_scheduling_proposal,false);
 assert.equal(p.workers[2].eligible_for_scheduling_proposal,false);
 assert.equal(p.grants_authority,false);assert.equal(p.execution_permitted,false);assert.equal(p.automatic_assignment,false);
 assert.throws(()=>buildWorkerAvailabilityCapacityState({company_id,capacity_snapshot,availability:[{company_id:'other',worker_id:'a',state:'AVAILABLE'}]}),/cross-company/);
});
