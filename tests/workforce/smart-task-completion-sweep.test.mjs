import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleCompletionSweep,COMPLETION_SWEEP_COMPANY_LIMIT,COMPLETION_SWEEP_JOB_LIMIT} from '../../server/workforce/smart-tasks/completion-sweep.ts';

const id=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
function harness(ids){
  let allowed=[...ids], job, fail, onPage=()=>{}, active=false;
  const scans=[],limits=[],reports=[];
  const pool={async connect(){
    let company;
    return {async query(sql,args=[]){
      if(sql.startsWith("SELECT set_config"))company=args[1];
      if(sql.includes('FROM public.smart_task_heads h')){
        scans.push(company);
        if(company===fail)throw Error('private failure');
        return {rows:active?[{owner_user_id:'owner'}]:[]};
      }
      if(sql.includes('business_actor_role'))return {rows:[{role:'owner'}]};
      if(sql.includes('FROM public.work_orders j')){
        limits.push([company,args[2]]);
        return {rows:onPage(company,args[2])??[]};
      }
      return {rows:[]};
    },release(){}};
  }};
  scheduleCompletionSweep({schedule:spec=>{job=spec;},pool,now:()=>1000,companies:()=>allowed,report:counts=>reports.push(counts)});
  return {scans,limits,reports,tick:()=>job.work({}),allow:v=>{allowed=v;},fail:v=>{fail=v;},active:()=>{active=true;},onPage:fn=>{onPage=fn;}};
}
test('completion recovery rotates distinct tenants in bounded batches rather than one tenant per tick',async()=>{
  const ids=Array.from({length:6},(_,i)=>id(i+1)),h=harness(ids);
  assert.equal(COMPLETION_SWEEP_COMPANY_LIMIT,4);
  await h.tick();assert.deepEqual(h.scans,ids.slice(0,4));
  await h.tick();assert.deepEqual(h.scans.slice(4),[ids[4],ids[5],ids[0],ids[1]]);
  assert.deepEqual(h.reports,[{visited:0,dispatched:0,failed:0},{visited:0,dispatched:0,failed:0}]);
});
test('empty pages redistribute unused candidate capacity and retain the single-tenant limit',async()=>{
  const ids=Array.from({length:4},(_,i)=>id(i+1)),h=harness(ids);
  h.active();await h.tick();
  assert.equal(COMPLETION_SWEEP_JOB_LIMIT,20);
  assert.deepEqual(h.limits.map(x=>x[1]),[5,6,10,20]);
  const single=harness([ids[0]]);single.active();await single.tick();
  assert.deepEqual(single.limits,[[ids[0],20]]);
});
test('a failed tenant does not block other tenants and a live removal prevents the next scan',async()=>{
  const ids=[id(1),id(2),id(3),id(4)],h=harness(ids);
  h.active();h.fail(ids[0]);h.onPage(co=>{if(co===ids[1])h.allow([ids[0],ids[1],ids[3]]);});
  await h.tick();
  assert.deepEqual(h.scans,[ids[0],ids[1],ids[3]]);
  assert.deepEqual(h.reports,[{visited:0,dispatched:0,failed:1}]);
  assert.doesNotMatch(JSON.stringify(h.reports),/private failure/);
});
test('invalid live configuration never acquires a tenant connection',async()=>{
  for(const ids of [[id(2),id(1)],[id(1),id(1)],['invalid']]){
    const h=harness(ids);await h.tick();assert.deepEqual(h.scans,[]);
  }
});

test('revoked pages still consume candidate budget; skipped tenants do not dispatch',async()=>{
  const ids=[id(1),id(2),id(3),id(4)],h=harness(ids);
  h.active();
  h.onPage((co,limit)=>{
    if(co===ids[0]){
      h.allow(ids.slice(1));
      return Array.from({length:limit},(_,i)=>({id:id(100+i)}));
    }
    return [];
  });
  await h.tick();
  assert.deepEqual(h.limits.map(x=>x[1]),[5,5,7,15]);
  assert.deepEqual(h.reports,[{visited:0,dispatched:0,failed:0}]);
});
