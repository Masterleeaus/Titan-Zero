import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverCalendarTask, MAX_RECOVERY_SLOTS_PER_PASS } from '../../server/workforce/smart-tasks/calendar-recovery.ts';
import { dueWallClockSlots } from '../../server/workforce/smart-tasks/schedule-slots.ts';
import { durableRunKey } from '../../server/workforce/smart-tasks/durable-claims.ts';
import { createCalendarCursorStore } from '../../server/workforce/smart-tasks/calendar-cursor-store.ts';

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id='overdue-invoice-check';
const start=Date.parse('2026-04-03T00:00:00Z'), through=Date.parse('2026-04-06T00:00:00Z');
const initial={companyId:A,taskId:id,version:'1.0.0',headRevision:2,revision:1,watermark:start,
 schedule:{every:'1d',at:'09:00',timezone:'Australia/Melbourne',anchorDate:'2026-04-03'}};
const slots=dueWallClockSlots(initial.schedule,start,through);
const key=slot=>durableRunKey({companyId:A,taskId:id,taskVersion:initial.version,kind:'schedule',ref:slot.ref});
const claim=(slot,phase='completed')=>({companyId:A,taskId:id,taskVersion:initial.version,key:key(slot),phase,nextStep:1,revision:3});
function harness(){
 let cursor=structuredClone(initial);
 const claims=new Map(), fired=[], advances=[];
 return {claims,fired,advances,get cursor(){return cursor;},set cursor(value){cursor=value;},deps:{
  cursors:{current:async()=>cursor&&structuredClone(cursor),advance:async(expected,t)=>{
   if(!cursor||expected.revision!==cursor.revision||expected.headRevision!==cursor.headRevision)return null;
   advances.push(t);cursor={...cursor,watermark:t,revision:cursor.revision+1};return structuredClone(cursor);
  }},
  claims:{get:async(_co,k)=>claims.get(k)??null},
  dispatch:async(expected,slot)=>{
   assert.equal(expected.headRevision,2);fired.push(slot.ref);claims.set(key(slot),claim(slot));
  },
 }};
}
test('recovery dispatches each missed DST-correct slot once and persists watermark',async()=>{
 const h=harness();
 h.claims.set(key(slots[0]),claim(slots[0])); // crash after durable completion before watermark
 const result=await recoverCalendarTask(A,id,through,h.deps);
 assert.deepEqual(result,{status:'advanced',watermark:through,processed:3});
 assert.deepEqual(h.fired,slots.slice(1).map(s=>s.ref));
 assert.deepEqual(h.advances,[...slots.map(s=>s.dueAt),through]);
 assert.deepEqual(await recoverCalendarTask(A,id,through,h.deps),{status:'current',watermark:through,processed:0});
});
test('uncertain, failed, and in-progress durable claims stop recovery without redispatch',async()=>{
 for(const phase of ['ready','executing','awaiting_approval','uncertain','failed']){
  const h=harness();h.claims.set(key(slots[1]),claim(slots[1],phase));
  const result=await recoverCalendarTask(A,id,through,h.deps);
  assert.equal(result.reason,'run_'+phase);assert.equal(result.watermark,slots[0].dueAt);
  assert.deepEqual(h.fired,[slots[0].ref]);assert.deepEqual(h.advances,[slots[0].dueAt]);
 }
});
test('dispatch failure or missing durable claim never moves watermark',async()=>{
 const h=harness();h.deps.dispatch=async()=>{throw Error('lost response');};
 await assert.rejects(recoverCalendarTask(A,id,through,h.deps),/lost response/);
 assert.equal(h.cursor.watermark,start);assert.equal(h.advances.length,0);
 h.deps.dispatch=async()=>({outcome:'completed'});
 assert.equal((await recoverCalendarTask(A,id,through,h.deps)).reason,'durable_run_missing');
 assert.equal(h.cursor.watermark,start);
});
test('paused or changed activation and competing cursor CAS are fail closed',async()=>{
 const h=harness();h.cursor=null;
 assert.equal((await recoverCalendarTask(A,id,through,h.deps)).status,'inactive');
 const c=harness();c.deps.cursors.advance=async()=>null;
 assert.equal((await recoverCalendarTask(A,id,through,c.deps)).status,'changed');
 assert.equal(c.fired.length,1);assert.equal(c.cursor.watermark,start);
 const changed=harness();let reads=0;
 changed.deps.cursors.current=async()=>++reads===1?initial:{...initial,headRevision:3};
 assert.equal((await recoverCalendarTask(A,id,through,changed.deps)).status,'changed');
 assert.equal(changed.fired.length,0);
});
test('large outage and foreign persisted evidence cannot silently skip work',async()=>{
 const h=harness();
 assert.equal((await recoverCalendarTask(A,id,start+32*86400000,h.deps)).reason,'recovery_window_exceeded');
 assert.equal((await recoverCalendarTask(A,id,start-1,h.deps)).reason,'clock_before_watermark');
 h.claims.set(key(slots[0]),{...claim(slots[0]),companyId:B});
 await assert.rejects(recoverCalendarTask(A,id,through,h.deps),/identity mismatch/);
 assert.equal(h.fired.length,0);assert.equal(h.advances.length,0);
});
test('empty window advances without dispatch and cancelled claims are terminal',async()=>{
 const h=harness();
 assert.equal((await recoverCalendarTask(A,id,start+60000,h.deps)).processed,0);
 assert.equal(h.cursor.watermark,start+60000);assert.equal(h.fired.length,0);
 h.claims.set(key(slots[0]),claim(slots[0],'cancelled'));
 assert.equal((await recoverCalendarTask(A,id,slots[0].dueAt,h.deps)).processed,1);
 assert.equal(h.fired.length,0);
});
test('cursor adapter uses active revision, monotonic CAS and validated tenant identity',async()=>{
 const row={company_id:A,task_id:id,task_version:'1.0.0',head_revision:2,revision:1,
 watermark_ms:String(start),timezone:'Australia/Melbourne',anchor_date:'2026-04-03',every:'1d',at:'09:00'};
 const calls=[];
 const store=createCalendarCursorStore({async query(sql,values){
  calls.push({sql,values});
  if(sql.startsWith('UPDATE'))return{rows:[],rowCount:0};
  return{rows:[row],rowCount:1};
 }});
 assert.deepEqual(await store.current(A,id),initial);
 assert.match(calls[0].sql,/h\.revision=c\.head_revision/);
 assert.equal(await store.advance(initial,start+1),null);
 assert.deepEqual(calls[1].values,[A,id,2,'1.0.0',1,start,start+1]);
 await assert.rejects(store.advance(initial,start),/Invalid calendar advance/);
 await assert.rejects(store.current('not-a-tenant',id),/Invalid calendar identity/);
 await assert.rejects(store.current(B,id),/Invalid persisted calendar cursor/);
});

test('bounded recovery preserves unprocessed slots and catches up on the next pass',async()=>{
 const h=harness();
 const end=Date.parse('2026-04-16T00:00:00Z');
 const due=dueWallClockSlots(initial.schedule,start,end);
 assert.ok(due.length>MAX_RECOVERY_SLOTS_PER_PASS);
 h.claims.set(key(due[0]),claim(due[0]));
 const first=await recoverCalendarTask(A,id,end,h.deps);
 assert.deepEqual(first,{status:'advanced',watermark:due[MAX_RECOVERY_SLOTS_PER_PASS-1].dueAt,processed:MAX_RECOVERY_SLOTS_PER_PASS,reason:'recovery_batch_limit'});
 assert.deepEqual(h.fired,due.slice(1,MAX_RECOVERY_SLOTS_PER_PASS).map(s=>s.ref));
 assert.equal(h.advances.length,MAX_RECOVERY_SLOTS_PER_PASS);
 const second=await recoverCalendarTask(A,id,end,h.deps);
 assert.deepEqual(second,{status:'advanced',watermark:end,processed:due.length-MAX_RECOVERY_SLOTS_PER_PASS});
 assert.deepEqual(h.fired,due.slice(1).map(s=>s.ref));
 assert.equal(new Set(h.fired).size,h.fired.length);
});
test('batch boundary leaves uncertain next occurrence untouched until reconciliation',async()=>{
 const h=harness();
 const end=Date.parse('2026-04-16T00:00:00Z');
 const due=dueWallClockSlots(initial.schedule,start,end);
 const blocked=due[MAX_RECOVERY_SLOTS_PER_PASS];
 h.claims.set(key(blocked),claim(blocked,'uncertain'));
 assert.equal((await recoverCalendarTask(A,id,end,h.deps)).reason,'recovery_batch_limit');
 const before=h.cursor.watermark;
 const next=await recoverCalendarTask(A,id,end,h.deps);
 assert.deepEqual(next,{status:'blocked',watermark:before,processed:0,reason:'run_uncertain'});
 assert.equal(h.fired.length,MAX_RECOVERY_SLOTS_PER_PASS);
 assert.equal(h.cursor.watermark,before);
});
test('exactly one full batch advances the empty remainder normally',async()=>{
 const h=harness();
 const end=Date.parse('2026-04-11T00:00:00Z');
 const due=dueWallClockSlots(initial.schedule,start,end);
 assert.equal(due.length,MAX_RECOVERY_SLOTS_PER_PASS);
 assert.deepEqual(await recoverCalendarTask(A,id,end,h.deps),{status:'advanced',watermark:end,processed:MAX_RECOVERY_SLOTS_PER_PASS});
 assert.equal(h.fired.length,MAX_RECOVERY_SLOTS_PER_PASS);
});
