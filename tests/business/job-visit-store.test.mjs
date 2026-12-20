import test from 'node:test';
import assert from 'node:assert/strict';
import {createJobVisit,assignJobVisit,changeJobVisit,changeWorkOrder,getJobVisitPage} from '../../server/modules/business/job-visit-store.mjs';
import {isUnchangedBusinessRow} from '../../server/modules/business/business-mutation-result.mjs';
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const A=uuid(1),J=uuid(2),V=uuid(3),U=uuid(4);
const now=new Date('2026-12-14T07:41:00Z');
const later=new Date('2026-12-14T08:41:00Z');
const job=(status='scheduled')=>({id:J,companyId:A,status,completedAt:null,transactionTime:now});
const visit=(status='scheduled',more={})=>({id:V,companyId:A,workOrderId:J,status,assignedUserId:U,arrivedAt:null,completedAt:null,techNotes:null,...more});
function db(responses){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});assert.ok(responses.length,'unexpected query');const rows=responses.shift();return {rows};}};}
test('invalid intervals do not query the database',async()=>{const c=db([]);await assert.rejects(createJobVisit(c,A,J,later,now),/interval/);assert.equal(c.calls.length,0);});
test('missing or closed job prevents visit creation',async()=>{const c=db([[]]);assert.equal(await createJobVisit(c,A,J,now,later),null);assert.match(c.calls[0].sql,/company_id=\$1.*FOR UPDATE/);await assert.rejects(createJobVisit(db([[job('completed')]]),A,J,now,later),/closed/);});
test('visit creation locks parent then inserts tenant-scoped record',async()=>{const row=visit('scheduled',{assignedUserId:null});const c=db([[job('draft')],[row]]);assert.equal(await createJobVisit(c,A,J,now,later),row);assert.match(c.calls[0].sql,/work_orders.*FOR UPDATE/);assert.match(c.calls[1].sql,/INSERT INTO visits/);assert.deepEqual(c.calls[1].args,[A,J,now,later]);});
test('assignment checks current membership before any write',async()=>{const c=db([[job()],[visit('scheduled',{assignedUserId:null})],[{active:false}]]);await assert.rejects(assignJobVisit(c,A,J,V,U),/membership/);assert.equal(c.calls.length,3);assert.match(c.calls[2].sql,/business_staff_is_active/);});
test('active staff assigned only to the locked scoped visit; repeat is a no-op',async()=>{const row=visit();const c=db([[job()],[visit('scheduled',{assignedUserId:null})],[{active:true}],[],[{conflict:false}],[row]]);assert.equal(await assignJobVisit(c,A,J,V,U),row);assert.match(c.calls[3].sql,/pg_advisory_xact_lock/);assert.deepEqual(c.calls[3].args,[A+':visit-assignment:'+U]);assert.match(c.calls[4].sql,/target\.company_id=\$1.*other\.scheduled_start<target\.scheduled_end.*other\.scheduled_end>target\.scheduled_start/);assert.deepEqual(c.calls[4].args,[A,J,V,U]);assert.deepEqual(c.calls[5].args,[A,J,V,U]);const repeat=db([[job()],[row],[{active:true}]]);assert.equal(await assignJobVisit(repeat,A,J,V,U),row);assert.equal(repeat.calls.length,3);assert.equal(isUnchangedBusinessRow(row),true);});
test('completion note is written with the visit transition using transaction time',async()=>{const row=visit('completed',{techNotes:'Done',completedAt:now});const c=db([[job('in_progress')],[visit('in_progress')],[row]]);assert.equal(await changeJobVisit(c,A,J,V,'completed',' Done '),row);assert.deepEqual(c.calls[2].args,[A,J,V,'completed',null,now,'Done']);await assert.rejects(changeJobVisit(db([]),A,J,V,'arrived','note'),/Invalid completion note/);});
test('work order completion refuses unfinished persisted criteria',async()=>{const c=db([[job('in_progress')],[visit('completed',{techNotes:'Done'})],[],[{required:true,completed:false}]]);await assert.rejects(changeWorkOrder(c,A,J,'completed'),/criteria outstanding/);assert.equal(c.calls.length,4);assert.match(c.calls[3].sql,/visit_checklist_items/);});
test('work order completes only after persisted visits and evidence are loaded',async()=>{const row={id:J,companyId:A,status:'completed',completedAt:now};const c=db([[job('in_progress')],[visit('completed')],[{id:uuid(5),companyId:A,visitId:V,signerName:'Customer'}],[{required:true,completed:true}],[row]]);assert.equal(await changeWorkOrder(c,A,J,'completed'),row);assert.match(c.calls[1].sql,/FOR UPDATE/);assert.match(c.calls[2].sql,/job_signoffs/);assert.deepEqual(c.calls[4].args,[A,J,'completed',now]);});

test('same-state visit and job transitions are internally marked and perform no update',async()=>{
 const v=visit('completed',{techNotes:'Done',completedAt:now});
 const visitReplay=db([[job('completed')],[v]]);
 const replay=await changeJobVisit(visitReplay,A,J,V,'completed','Done');
 assert.equal(isUnchangedBusinessRow(replay),true);
 assert.equal(visitReplay.calls.length,2);
 assert.deepEqual(JSON.parse(JSON.stringify(replay)),JSON.parse(JSON.stringify(v)));
 const j=job('completed');
 const jobReplay=db([[j],[v]]);
 const result=await changeWorkOrder(jobReplay,A,J,'completed');
 assert.equal(isUnchangedBusinessRow(result),true);
 assert.equal(jobReplay.calls.length,2);
 assert.equal('transactionTime' in result,false);
});

test('out-of-order visit writes refuse after parent and child locks without mutation',async()=>{
 for(const [parent,from,to,reason] of [['draft','scheduled','arrived',/Schedule job/],['scheduled','in_progress','completed',/Start job/]]){
  const c=db([[job(parent)],[visit(from)]]);
  await assert.rejects(changeJobVisit(c,A,J,V,to),reason);
  assert.equal(c.calls.length,2);
  assert.ok(c.calls.every(x=>x.sql.includes('FOR UPDATE')));
 }
});
test('legacy completed visit reconciles parent through explicit status writes only',async()=>{
 const v=visit('completed',{techNotes:'Done',completedAt:now});
 for(const [from,to] of [['draft','scheduled'],['scheduled','in_progress']]){
  const row={id:J,companyId:A,status:to,completedAt:null};
  const c=db([[job(from)],[v],[row]]);
  assert.equal(await changeWorkOrder(c,A,J,to),row);
  assert.equal(c.calls.length,3);
  assert.match(c.calls[2].sql,/UPDATE work_orders/);
  assert.deepEqual(c.calls[2].args,[A,J,to,null]);
 }
});

test('paged visit eligibility uses all canonical evidence at 99, 100 and 101 visits',async()=>{
 for(const n of [99,100,101]){
  const rows=Array.from({length:n},(_,i)=>visit('completed',{id:uuid(1000+i),techNotes:'Done',completedAt:now}));
  const c=db([[job('in_progress')],rows,[],[]]);
  const page=await getJobVisitPage(c,A,J);
  assert.equal(page.total,n);assert.equal(page.rows.length,Math.min(n,100));
  assert.deepEqual(page.actions,['completed','cancelled']);
  assert.equal(page.jobStatus,'in_progress');
  assert.ok(c.calls.every(x=>!x.sql.includes('UPDATE work_orders')));
  if(n===101){
   const later=await getJobVisitPage(db([[job('in_progress')],rows,[],[]]),A,J,100);
   assert.deepEqual(later.rows,[rows[100]]);
   const outstanding=[...rows.slice(0,100),{...rows[100],status:'scheduled'}];
   assert.deepEqual((await getJobVisitPage(db([[job('in_progress')],outstanding,[],[]]),A,J)).actions,[]);
   assert.deepEqual((await getJobVisitPage(db([[job('in_progress')],rows,[],[{required:true,completed:false}]]),A,J)).actions,['cancelled']);
   const noEvidence=[...rows.slice(0,100),{...rows[100],techNotes:null}];
   assert.deepEqual((await getJobVisitPage(db([[job('in_progress')],noEvidence,[],[]]),A,J)).actions,['cancelled']);
  }
 }
 assert.equal(await getJobVisitPage(db([[]]),A,J),null);
 for(const offset of [-100,1,100001,NaN])await assert.rejects(getJobVisitPage(db([]),A,J,offset),/page/);
});

test('overlap or missing conflict evidence refuses the actual assignment write',async()=>{
 for(const evidence of [[{conflict:true}],[],[{conflict:null}]]){
  const c=db([[job()],[visit('scheduled',{assignedUserId:null})],[{active:true}],[],evidence]);
  await assert.rejects(assignJobVisit(c,A,J,V,U),/overlapping visit/);
  assert.equal(c.calls.length,5);
  assert.ok(c.calls.every(x=>!x.sql.includes('UPDATE visits SET')));
 }
});


test('mounted visit-page store projects full outstanding workload on every page without a write',async()=>{
 const rows=Array.from({length:101},(_,i)=>visit('scheduled',{id:uuid(2000+i),assignedUserId:i===100?null:U,scheduledStart:now,scheduledEnd:later}));
 for(const offset of [0,100]){
  const c=db([[job()],rows]);
  const page=await getJobVisitPage(c,A,J,offset);
  assert.equal(page.total,101);assert.equal(page.rows.length,offset?1:100);
  assert.deepEqual(page.workload,{assignedVisits:100,unassignedVisits:1,assignedStaffCount:1,invalidIntervals:0,assignedScheduledMinutes:6000,unassignedScheduledMinutes:60,totalScheduledMinutes:6060});
  assert.equal(c.calls.length,2);assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
 }
});
