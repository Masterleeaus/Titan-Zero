import test from 'node:test';
import assert from 'node:assert/strict';
import {jobDetailPath,verifiedJobDetail,jobPath,visitPath,assignmentPayload,visitInterval,visitStatusPayload,jobActions,visitActions,staffSearchPath,eligibleStaff,selectedStaffAssignment,jobVisitPagePath,validatedJobVisitPage} from '../../client/src/lib/business-job-form.ts';
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
test('paths and assignment validate canonical identifiers',()=>{
 assert.equal(jobPath(A,'visits'),'/api/desk/business/jobs/'+A+'/visits');
 assert.equal(visitPath(A,B,'assignment'),'/api/desk/business/jobs/'+A+'/visits/'+B+'/assignment');
 assert.deepEqual(assignmentPayload(' '+A+' '),{userId:A});
 assert.throws(()=>assignmentPayload('legacy-id'));
 assert.throws(()=>visitPath(A,'../status','status'));
});
test('visit intervals serialize exact instants and reject reversed or invalid times',()=>{
 assert.deepEqual(visitInterval('2027-01-01T09:00:00+11:00','2027-01-01T10:00:00+11:00'),{start:'2026-12-31T22:00:00.000Z',end:'2026-12-31T23:00:00.000Z'});
 assert.throws(()=>visitInterval('bad','2027-01-01'));
 assert.throws(()=>visitInterval('2027-01-02','2027-01-01'));
});
test('completion evidence is mandatory and only sent on completion',()=>{
 assert.deepEqual(visitStatusPayload('completed',' Cleaned '),{status:'completed',completionNote:'Cleaned'});
 assert.deepEqual(visitStatusPayload('arrived','ignored'),{status:'arrived'});
 assert.throws(()=>visitStatusPayload('completed',' '));
 assert.throws(()=>visitStatusPayload('completed','x'.repeat(4001)));
});
test('visit actions respect assignment and terminal state',()=>{
 assert.deepEqual(visitActions('draft',{status:'scheduled',assignedUserId:null}),['cancelled']);
 assert.deepEqual(visitActions('scheduled',{status:'scheduled',assignedUserId:A}),['arrived','cancelled']);
 assert.deepEqual(visitActions('draft',{status:'scheduled',assignedUserId:A}),['cancelled']);
 assert.deepEqual(visitActions('scheduled',{status:'in_progress',assignedUserId:A}),['cancelled']);
 assert.deepEqual(visitActions('in_progress',{status:'in_progress',assignedUserId:A}),['completed','cancelled']);
 assert.deepEqual(visitActions('completed',{status:'scheduled',assignedUserId:A}),[]);
});
test('job transitions require visits and complete list',()=>{
 const v=(status,assignedUserId=A)=>({status,assignedUserId});
 assert.deepEqual(jobActions('draft',[v('scheduled')]),['scheduled']);
 assert.deepEqual(jobActions('scheduled',[v('arrived')]),['in_progress']);
 assert.deepEqual(jobActions('in_progress',[v('completed'),v('cancelled')]),['completed','cancelled']);
 assert.deepEqual(jobActions('in_progress',[v('completed'),v('scheduled')]),[]);
 assert.deepEqual(jobActions('in_progress',[v('completed')],false),[]);
});

test('staff search encodes literal names and bounds pagination',()=>{
 assert.equal(staffSearchPath(' Alex & Co '),'/api/desk/business/staff?search=Alex%20%26%20Co&limit=100&offset=0');
 assert.equal(staffSearchPath('',100),'/api/desk/business/staff?search=&limit=100&offset=100');
 assert.throws(()=>staffSearchPath('x'.repeat(101)));
 assert.throws(()=>staffSearchPath('',-1));
 assert.throws(()=>staffSearchPath('',100001));
});
test('staff choices fail closed for foreign, malformed, duplicate and absent rows',()=>{
 const row={id:B,name:'Alex',companyId:A,role:'member'};
 assert.deepEqual(eligibleStaff([row],A),[row]);
 assert.deepEqual(selectedStaffAssignment([row],B),{userId:B});
 assert.throws(()=>eligibleStaff([{...row,companyId:B}],A));
 assert.throws(()=>eligibleStaff([{...row,id:'legacy'}],A));
 assert.throws(()=>eligibleStaff([{...row,role:'unknown'}],A));
 assert.throws(()=>eligibleStaff([row,row],A));
 assert.throws(()=>selectedStaffAssignment([row],A));
});

test('recovery actions expose normal parent steps for persisted advanced assigned visits',()=>{
 for(const status of ['arrived','in_progress','completed']){
  const row={status,assignedUserId:A};
  assert.ok(jobActions('draft',[row]).includes('scheduled'));
  assert.ok(jobActions('scheduled',[row]).includes('in_progress'));
  assert.ok(!jobActions('draft',[{...row,assignedUserId:null}]).includes('scheduled'));
  assert.deepEqual(jobActions('draft',[row],false),[]);
 }
 assert.ok(!jobActions('draft',[{status:'cancelled',assignedUserId:A}]).includes('scheduled'));
});

test('visit pages validate scope, complete-page length, and server eligibility independently of the page size',()=>{
 const rows=Array.from({length:100},(_,i)=>({id:'00000000-0000-4000-8000-'+String(i+1000).padStart(12,'0'),companyId:A,workOrderId:B,status:'completed'}));
 const workload={assignedVisits:0,unassignedVisits:0,assignedStaffCount:0,invalidIntervals:0,assignedScheduledMinutes:0,unassignedScheduledMinutes:0,totalScheduledMinutes:0};
 const p={companyId:A,jobId:B,jobStatus:'in_progress',total:100,offset:0,rows,actions:['completed','cancelled'],workload};
 assert.equal(jobVisitPagePath(B,100),'/api/desk/business/jobs/'+B+'/visit-page?offset=100');
 assert.deepEqual(validatedJobVisitPage(p,A,B,0).actions,['completed','cancelled']);
 assert.deepEqual(validatedJobVisitPage({...p,total:101,actions:[]},A,B,0).actions,[]);
 const tail={...p,total:101,offset:100,rows:[{...rows[0],status:'scheduled'}],actions:[]};
 assert.deepEqual(validatedJobVisitPage(tail,A,B,100).rows,tail.rows);
 for(const patch of [{companyId:B},{jobId:A},{offset:100},{total:99},{rows:[...rows.slice(0,99),rows[0]]},{actions:['complete']},{actions:['completed','completed']},{workload:undefined}])assert.throws(()=>validatedJobVisitPage({...p,...patch},A,B,0),/unavailable/);
 assert.throws(()=>jobVisitPagePath(B,1),/page/);
});

test('exact job lookup validates identity, company and detail shape',()=>{
 const row={id:B,companyId:A,clientId:A,propertyId:null,title:'Historical job',status:'completed',totalCents:1500,currency:'AUD',completedAt:'2026-12-01T00:00:00Z'};
 assert.equal(jobDetailPath(B),'/api/desk/business/jobs/'+B);
 assert.deepEqual(verifiedJobDetail(row,A,B),row);
 assert.throws(()=>jobDetailPath('../status'));
 for(const value of [null,{...row,id:A},{...row,companyId:B},{...row,clientId:'bad'},{...row,propertyId:'bad'},{...row,status:'unknown'},{...row,totalCents:-1},{...row,currency:'bad'},{...row,completedAt:'invalid'}])assert.throws(()=>verifiedJobDetail(value,A,B),/unavailable/);
});
