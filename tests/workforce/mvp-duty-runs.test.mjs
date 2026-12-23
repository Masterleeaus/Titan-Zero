import test from 'node:test';
import assert from 'node:assert/strict';
import {composeWorkforceRuntime} from '../../server/workforce/runtime/compose.ts';
import {createMemoryRunStore} from '../../server/workforce/runtime/store.ts';
import {createControlState,seedControls,pauseAgent,stopRun,stopAllAgentWork,resumeAllAgentWork} from '../../server/workforce/runtime/controls.ts';
import {role as quoteFollowUp} from '../../server/workforce/catalogue/roles/quote-follow-up.ts';
import {role as scheduleBrief} from '../../server/workforce/catalogue/roles/field-daily-schedule-brief.ts';
import {role as paymentReminder} from '../../server/workforce/catalogue/roles/payment-reminder.ts';
import {checkDraftFacts} from '../../server/workforce/runtime/draft-checks.ts';
import {createMemoryDutyItemClaims} from '../../server/workforce/runtime/duty-item-claims.ts';
import {dutyAgent,dutyReads,dutyTools,dutyOutcome,decodeDutyReceipt,encodeDutyReceipt,MAX_DUTY_DRAFTS,REPEAT_DRAFT_DAYS,DUTY_FACT_RULES,QUOTE_SITE_VIEWING_NOTE,REMINDER_CONFIRMATION_NOTE,QUOTE_FOLLOW_UP_SUBJECT,INVOICE_REMINDER_SUBJECT} from '../../server/workforce/capabilities/mvp-duty-runs.ts';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const C1='33333333-3333-4333-8333-333333333333', C2='44444444-4444-4444-8444-444444444444';
const NOW=new Date('2026-12-18T00:00:00.000Z');
const daysAgo=(n)=>new Date(NOW.getTime()-n*86_400_000).toISOString();

function roster(){
 const row=(agentId,roleId,teamId,autonomy='suggest',permissions=[])=>({companyId:A,agentId,roleId,teamId,status:'active',autonomy,permissions,channels:['email']});
 return [
  row('sales-lead','sales-team-lead','sales'),row('quotes','quote-follow-up','sales','auto',['estimates.list','customer_messages.draft']),
  row('ops-lead','operations-team-lead','operations'),row('brief','field-daily-schedule-brief','operations','suggest',['project_visits.list','work_orders.list','users.list']),
  row('finance-lead','finance-admin-team-lead','finance-admin'),row('reminders','payment-reminder','finance-admin','auto',['invoices.list','customer_messages.draft']),
 ];
}

function fixture(overrides={},runtimeOverrides={}){
 const store=createMemoryRunStore();
 const agents=roster();
 const calls={sql:[],invoices:0,approvals:0};
 const approvals=new Map();
 const state={paid:true,owner:true,afterRead:null,afterApprovalRead:null,controls:createControlState()};
 const data={
  estimates:[
   {company_id:A,id:'q-quiet',client_id:C1,property_id:null,work_order_id:null,status:'sent',total_cents:123456,notes:null,sent_at:daysAgo(5),expires_at:daysAgo(-10),created_at:daysAgo(6)},
   {company_id:A,id:'q-recent',client_id:C1,status:'sent',total_cents:5000,sent_at:daysAgo(1),expires_at:null,created_at:daysAgo(1)},
   {company_id:A,id:'q-expired',client_id:C1,status:'sent',total_cents:5000,sent_at:daysAgo(20),expires_at:daysAgo(2),created_at:daysAgo(20)},
   {company_id:A,id:'q-no-client',client_id:null,status:'sent',total_cents:5000,sent_at:daysAgo(9),expires_at:null,created_at:daysAgo(9)},
   {company_id:B,id:'q-foreign',client_id:C2,status:'sent',total_cents:999,sent_at:daysAgo(9),expires_at:null,created_at:daysAgo(9)},
  ],
  visits:[
   {company_id:A,id:'v-ok',work_order_id:'wo-1',assigned_user_id:'u-active',status:'scheduled',scheduled_start:'2026-12-18T22:00:00.000Z'},
   {company_id:A,id:'v-unassigned',work_order_id:'wo-1',assigned_user_id:null,status:'scheduled',scheduled_start:'2026-12-18T23:00:00.000Z'},
   {company_id:A,id:'v-gone',work_order_id:'wo-cancelled',assigned_user_id:'u-left',status:'scheduled',scheduled_start:'2026-12-18T23:30:00.000Z'},
   {company_id:A,id:'v-done',work_order_id:null,assigned_user_id:null,status:'completed',scheduled_start:'2026-12-18T21:00:00.000Z'},
   {company_id:B,id:'v-foreign',work_order_id:null,assigned_user_id:null,status:'scheduled',scheduled_start:'2026-12-18T21:00:00.000Z'},
  ],
  workOrders:[{company_id:A,id:'wo-cancelled',client_id:C1,property_id:null,title:'Clean',status:'cancelled',total_cents:1,completed_at:null}],
  staff:[{company_id:A,id:'u-active',name:'Staff',is_active:true}],
  invoices:[
   {companyId:A,id:'inv-late',invoiceNumber:'INV-7',clientId:C2,customerName:'Synthetic',total:'250.00',outstanding:'200.00',currency:'AUD',status:'partial',issuedAt:daysAgo(40),dueAt:daysAgo(10),paidAt:null},
   {companyId:A,id:'inv-zero',invoiceNumber:'INV-8',clientId:C2,customerName:'Synthetic',total:'250.00',outstanding:'0.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(40),dueAt:daysAgo(10),paidAt:null},
   {companyId:A,id:'inv-noclient',invoiceNumber:'INV-9',customerName:'Synthetic',total:'250.00',outstanding:'50.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(40),dueAt:daysAgo(10),paidAt:null},
   {companyId:B,id:'inv-foreign',invoiceNumber:'X',clientId:C1,customerName:'Foreign',total:'1.00',outstanding:'1.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(40),dueAt:daysAgo(10),paidAt:null},
  ],
  ...overrides,
 };
 const after=()=>{ if(state.afterRead){const f=state.afterRead;state.afterRead=null;f();} };
 const runtime=composeWorkforceRuntime({store,now:()=>state.now??NOW,controls:{state:()=>state.controls},
  catalogue:new Map([quoteFollowUp,scheduleBrief,paymentReminder].map(r=>[r.id,r])),
  approvalService:{
   async gateAction(req){calls.approvals++;const id=`approval-${approvals.size+1}`;
    approvals.set(id,{id,action:req.action,params:req.params,paramsSha256:req.context.paramsSha256,teamId:req.context.teamId??null,
     status:'pending',decidedBy:null,executedAt:null,teamApproved:false});
    return {status:'pending',approval:{id}};},
   async getApproval(company,id){assert.equal(company,A);state.afterApprovalRead?.();return approvals.get(id)??null;},
   async markExecuted(){return null;}},
  readStore:{async listBookings(){return [];},async getBooking(){return null;},async getInvoice(){return null;},async listPayments(){return [];},
   async listInvoices(company,query){calls.invoices++;assert.equal(company,A);assert.equal(query.status,'overdue');after();return data.invoices;}},
  tenantReads:{async run(company,fn){assert.equal(company,A);return fn({async query(sql,values){
   calls.sql.push(sql);assert.equal(values[0],A);after();
   if(/FROM estimates/.test(sql)){assert.ok(values.includes('sent'));return {rows:data.estimates,rowCount:data.estimates.length};}
   if(/FROM visits/.test(sql)){assert.ok(values.includes('2026-12-18'));return {rows:data.visits,rowCount:data.visits.length};}
   if(/FROM work_orders/.test(sql)){assert.ok(values.includes('cancelled'));return {rows:data.workOrders,rowCount:1};}
   if(/workforce_list_staff/.test(sql))return {rows:data.staff,rowCount:data.staff.length};
   throw Error('unexpected query '+sql);
  }});}},redact:value=>value,...runtimeOverrides});
 const authorize=async()=>state.paid && state.owner;
 const resolveFor=(duty)=>async()=>dutyAgent(A,agents,duty);
 const run=(duty,input={})=>runtime.runTeamDuty(A,duty,input,authorize,resolveFor(duty));
 const decide=(id,status)=>Object.assign(approvals.get(id),{status,decidedBy:'dashboard:owner-user',teamApproved:status==='approved'});
 const resume=(runId,draft)=>runtime.resumeTeamDuty(A,runId,draft,authorize,resolveFor('overdue-reminders'));
 return {store,agents,calls,state,runtime,run,authorize,resolveFor,approvals,decide,resume,data};
}

test('duty plans match the MVP pack, take fixed inputs and pick the team members exactly',()=>{
 assert.deepEqual(dutyTools('quiet-quote-follow-up'),['estimates.list','customer_messages.draft']);
 assert.deepEqual(dutyTools('overdue-reminders'),['invoices.list','customer_messages.draft']);
 assert.equal(dutyReads('morning-schedule-brief',{}),null);
 assert.equal(dutyReads('morning-schedule-brief',{date:'2026-02-30'}),null);
 assert.equal(dutyReads('morning-schedule-brief',{date:'2026-12-18',status:'any'}),null);
 assert.equal(dutyReads('quiet-quote-follow-up',{status:'draft'}),null);
 assert.equal(dutyReads('morning-schedule-brief',{date:'2026-12-18'}).length,3);
 const agents=roster();
 assert.deepEqual(dutyAgent(A,agents,'quiet-quote-follow-up'),{agentId:'quotes',leadId:'sales-lead',autonomy:'auto'});
 assert.deepEqual(dutyAgent(A,agents,'morning-schedule-brief'),{agentId:'brief',leadId:'ops-lead',autonomy:'suggest'});
 assert.equal(dutyAgent(B,agents,'quiet-quote-follow-up'),null);
 assert.equal(dutyAgent(A,[...agents,agents[1]],'quiet-quote-follow-up'),null,'two specialists is ambiguous');
 agents[1].autonomy='suggest';
 assert.equal(dutyAgent(A,agents,'quiet-quote-follow-up'),null,'a suggest agent cannot stage drafts');
 agents[1].autonomy='auto';agents[1].permissions=['estimates.list'];
 assert.equal(dutyAgent(A,agents,'quiet-quote-follow-up'),null,'every duty tool must be allowed');
 agents[1].permissions=['estimates.list','customer_messages.draft'];agents[0].status='paused';
 assert.equal(dutyAgent(A,agents,'quiet-quote-follow-up'),null,'a paused lead stops the team');
 assert.equal(decodeDutyReceipt('team_duty:morning-schedule-brief:1:1:complete'),null,'a brief never has drafts');
 assert.equal(decodeDutyReceipt(`team_duty:quiet-quote-follow-up:${MAX_DUTY_DRAFTS+1}:${MAX_DUTY_DRAFTS+1}:complete`),null);
 assert.equal(decodeDutyReceipt('team_duty:overdue-reminders:2:2:complete'),null,'one reminder per run');
 const receipt={duty:'overdue-reminders',items:1,drafts:1,truncated:false};
 assert.deepEqual(decodeDutyReceipt(encodeDutyReceipt(receipt)),receipt);
});

test('Sales follows up only quiet open quotes, staging drafts without a model, a send or an approval',async()=>{
 const f=fixture();
 const result=await f.run('quiet-quote-follow-up');
 assert.ok(result);
 assert.equal(result.run.status,'completed');
 assert.deepEqual(result.drafts.map(d=>d.sourceId),['q-quiet']);
 assert.equal(result.drafts[0].clientId,C1);
 assert.match(result.drafts[0].body,/13 Dec 2026 for \$1,234\.56/);
 assert.match(result.drafts[0].body,/valid until 28 Dec 2026/);
 assert.ok(result.drafts[0].body.endsWith(QUOTE_SITE_VIEWING_NOTE),'every quote follow-up ends with the site viewing or staff confirmation note');
 assert.equal(result.drafts[0].subject,QUOTE_FOLLOW_UP_SUBJECT);
 assert.equal(result.status,'completed');
 assert.deepEqual(decodeDutyReceipt(result.run.reason),{duty:'quiet-quote-follow-up',items:1,drafts:1,truncated:false});
 assert.doesNotMatch(result.run.reason,/q-quiet|1234/);
 assert.equal(result.run.budget.tokensUsed,0);
 assert.deepEqual(result.run.team.roles['quote-follow-up'].tools,['estimates.list','customer_messages.draft']);
 assert.equal(f.calls.approvals,0);
 const audit=await f.store.listAudit(A,result.run.id);
 const decisions=audit.filter(e=>e.kind==='tool.decision').map(e=>[e.data.toolId,e.data.outcome]);
 assert.ok(decisions.some(([t,o])=>t==='customer_messages.draft'&&o==='staged'));
 assert.ok(!decisions.some(([t])=>t==='customer_messages.send'));
 assert.ok(!audit.some(e=>e.kind==='tool.execution'&&e.data.toolId==='customer_messages.draft'),'a draft is never executed');
 const send=await f.runtime.engine.callTool(A,result.run.id,{toolId:'customer_messages.send',params:{clientId:C1,channel:'email',body:'x'},
  actor:{kind:'agent',agentId:'quotes',roleId:'quote-follow-up'}});
 assert.equal(send.ok,false);
});

test('Finance Administration waits for an owner or admin approval before staging one overdue reminder',async()=>{
 const f=fixture();
 const waiting=await f.run('overdue-reminders');
 assert.ok(waiting);
 assert.equal(waiting.status,'awaiting_approval');
 assert.equal(waiting.run.status,'awaiting_approval');
 assert.deepEqual(waiting.drafts,[]);
 const draft=waiting.pending.draft;
 assert.equal(draft.sourceId,'inv-late');assert.equal(draft.clientId,C2);
 assert.match(draft.body,/invoice INV-7 was due on 8 Dec 2026 and \$200\.00 is still outstanding/);
 assert.equal(draft.subject,INVOICE_REMINDER_SUBJECT);
 assert.ok(draft.body.endsWith(REMINDER_CONFIRMATION_NOTE),'every reminder says it is subject to staff confirmation');
 assert.equal(f.calls.invoices,1);
 const request=f.approvals.get(waiting.pending.approvalId);
 assert.equal(request.action,'customer_messages.draft');
 assert.equal(request.teamId,'finance-admin');
 assert.equal(request.params.body,draft.body,'the approver sees the reminder text');
 assert.equal(request.params.subject,draft.subject,'and its subject');
 let audit=await f.store.listAudit(A,waiting.run.id);
 assert.ok(!audit.some(e=>e.data?.outcome==='staged'),'nothing is staged before the approval');

 assert.equal(await f.resume(waiting.run.id,draft),null,'a pending approval does not stage');
 assert.equal((await f.store.getRun(A,waiting.run.id)).status,'awaiting_approval');
 f.decide(waiting.pending.approvalId,'approved');
 assert.equal(await f.resume(waiting.run.id,{...draft,body:draft.body+' Pay now.'}),null,'only the approved text can be staged');
 const done=await f.resume(waiting.run.id,draft);
 assert.ok(done);assert.equal(done.status,'completed');assert.equal(done.run.status,'completed');
 assert.deepEqual(decodeDutyReceipt(done.run.reason),{duty:'overdue-reminders',items:1,drafts:1,truncated:false});
 audit=await f.store.listAudit(A,waiting.run.id);
 assert.equal(audit.filter(e=>e.data?.outcome==='staged').length,1);
 assert.ok(!audit.some(e=>e.data?.toolId==='customer_messages.send'));
 assert.equal(await f.resume(waiting.run.id,draft),null,'a finished run cannot be resumed again');
});

test('a rejected reminder fails the run, and a lost membership cancels a waiting run',async()=>{
 const f=fixture();
 const first=await f.run('overdue-reminders');
 f.decide(first.pending.approvalId,'rejected');
 assert.equal(await f.resume(first.run.id,first.pending.draft),null);
 assert.equal((await f.store.getRun(A,first.run.id)).status,'failed');
 // A fresh business: the turned-down reminder above is not asked again within the repeat window.
 const g=fixture();
 const second=await g.run('overdue-reminders');
 g.decide(second.pending.approvalId,'approved');
 g.state.owner=false;
 assert.equal(await g.resume(second.run.id,second.pending.draft),null);
 assert.equal((await g.store.getRun(A,second.run.id)).status,'cancelled');
 assert.ok(!(await g.store.listAudit(A,second.run.id)).some(e=>e.data?.outcome==='staged'));
});

test('Operations briefs the day: unassigned, off-roster and cancelled-job visits, with no writes',async()=>{
 const f=fixture();
 const result=await f.run('morning-schedule-brief',{date:'2026-12-18'});
 assert.ok(result);
 assert.deepEqual(result.drafts,[]);
 assert.deepEqual(result.findings.map(x=>[x.visitId,x.kinds]),[['v-unassigned',['unassigned']],['v-gone',['off_roster','job_cancelled']]]);
 assert.deepEqual(decodeDutyReceipt(result.run.reason),{duty:'morning-schedule-brief',items:2,drafts:0,truncated:false});
 const audit=await f.store.listAudit(A,result.run.id);
 assert.ok(!audit.some(e=>e.data?.outcome==='staged'));
 assert.equal(f.calls.sql.length,3);
});

test('a cut staff list refuses the brief instead of flagging active staff as off roster',async()=>{
 const staff=Array.from({length:51},(_,i)=>({company_id:A,id:`u-${i}`,name:`S${i}`,is_active:true}));
 const f=fixture({staff});
 assert.equal(await f.run('morning-schedule-brief',{date:'2026-12-18'}),null);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'failed');
});

test('no plan, no owner, no specialist permission or a paused agent means no run and no reads',async()=>{
 const f=fixture();
 f.state.paid=false;
 assert.equal(await f.run('quiet-quote-follow-up'),null);
 f.state.paid=true;f.state.owner=false;
 assert.equal(await f.run('overdue-reminders'),null);
 f.state.owner=true;
 f.agents[5].permissions=['invoices.list'];
 assert.equal(await f.run('overdue-reminders'),null);
 f.agents[5].permissions=['invoices.list','customer_messages.draft'];
 f.state.controls=seedControls(createControlState(),A,[{agentId:'reminders',status:'active'}]);
 const paused=pauseAgent(f.state.controls,A,'reminders',{kind:'human',userId:'owner'});
 assert.equal(paused.ok,true);f.state.controls=paused.state;
 assert.equal(await f.run('overdue-reminders'),null);
 assert.equal(await f.runtime.runTeamDuty(B,'overdue-reminders',{},f.authorize,async()=>dutyAgent(B,f.agents,'overdue-reminders')),null,'another company has no team here');
 assert.equal(await f.runtime.runTeamDuty(A,'customer-send',{},f.authorize,f.resolveFor('overdue-reminders')),null);
 assert.equal(await f.runtime.runTeamDuty(A,'quiet-quote-follow-up',{},f.authorize,async()=>({agentId:'quotes',leadId:'sales-lead',autonomy:'suggest'})),null);
 assert.equal(f.calls.sql.length+f.calls.invoices,0);
 assert.deepEqual(await f.store.listRuns(A),[]);
});

test('a plan or membership withdrawn mid-run cancels the run and returns nothing',async()=>{
 const f=fixture();
 f.state.afterRead=()=>{f.state.paid=false;};
 assert.equal(await f.run('quiet-quote-follow-up'),null);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'cancelled');
 const audit=await f.store.listAudit(A,run.id);
 assert.ok(!audit.some(e=>e.data?.outcome==='staged'));
});

test('a stop from the controls ends the duty before drafts are staged',async()=>{
 const f=fixture();
 let read=false,stopped=false;
 f.state.afterRead=()=>{read=true;};
 const authorize=async()=>{
  if(read && !stopped){
   stopped=true;
   const [run]=await f.store.listRuns(A);
   const next=stopRun(f.state.controls,A,run.id,{kind:'human',userId:'owner'});
   assert.equal(next.ok,true);f.state.controls=next.state;
  }
  return true;
 };
 assert.equal(await f.runtime.runTeamDuty(A,'quiet-quote-follow-up',{},authorize,f.resolveFor('quiet-quote-follow-up')),null);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'cancelled');
 assert.ok(!(await f.store.listAudit(A,run.id)).some(e=>e.data?.outcome==='staged'));
 // Nothing was staged, so the quote is not held for the repeat window: the next run asks about it.
 const next=await f.run('quiet-quote-follow-up');
 assert.deepEqual(next.drafts.map(d=>d.sourceId),['q-quiet']);
});

test('the switch that stops all agent work ends a running duty and refuses new ones until a human lifts it',async()=>{
 const f=fixture();
 let read=false,stopped=false;
 f.state.afterRead=()=>{read=true;};
 const authorize=async()=>{
  if(read && !stopped){
   stopped=true;
   const next=stopAllAgentWork(f.state.controls,A,{kind:'human',userId:'owner'});
   assert.equal(next.ok,true);f.state.controls=next.state;
  }
  return true;
 };
 assert.equal(await f.runtime.runTeamDuty(A,'quiet-quote-follow-up',{},authorize,f.resolveFor('quiet-quote-follow-up')),null);
 const runs=await f.store.listRuns(A);
 assert.equal(runs.length,1);
 assert.equal(runs[0].status,'cancelled');
 assert.ok(!(await f.store.listAudit(A,runs[0].id)).some(e=>e.data?.outcome==='staged'));
 // While stopped, no new duty starts and nothing is read.
 read=false;
 assert.equal(await f.runtime.runTeamDuty(A,'quiet-quote-follow-up',{},async()=>true,f.resolveFor('quiet-quote-follow-up')),null);
 assert.equal(read,false);
 assert.equal((await f.store.listRuns(A)).length,1);
 // Lifted by a human, the duty runs again.
 const lifted=resumeAllAgentWork(f.state.controls,A,{kind:'human',userId:'owner'});
 assert.equal(lifted.ok,true);f.state.controls=lifted.state;
 const again=await f.runtime.runTeamDuty(A,'quiet-quote-follow-up',{},async()=>true,f.resolveFor('quiet-quote-follow-up'));
 assert.equal(again?.status,'completed');
});

test('a team does not draft again for the same quote within seven days, and drafts again after that',async()=>{
 const f=fixture();
 const first=await f.run('quiet-quote-follow-up');
 assert.deepEqual(first.drafts.map(d=>d.sourceId),['q-quiet']);
 const second=await f.run('quiet-quote-follow-up');
 assert.equal(second.status,'completed');
 assert.deepEqual(second.drafts,[],'the same quote is not drafted again the next run');
 assert.deepEqual(decodeDutyReceipt(second.run.reason),{duty:'quiet-quote-follow-up',items:0,drafts:0,truncated:false});
 f.state.now=new Date(NOW.getTime()+(REPEAT_DRAFT_DAYS+1)*86_400_000);
 const later=await f.run('quiet-quote-follow-up');
 // q-recent has also gone quiet by then, so it is drafted for the first time.
 assert.deepEqual(later.drafts.map(d=>d.sourceId),['q-quiet','q-recent'],'after the repeat window the quote is followed up again');
});

test('a repeat is skipped before the cap, so the next quote takes its place',async()=>{
 const extra=[];
 for(let i=0;i<MAX_DUTY_DRAFTS+2;i++) extra.push({company_id:A,id:`q-${String(i).padStart(2,'0')}`,client_id:C1,status:'sent',total_cents:1000+i,
  sent_at:daysAgo(30-i),expires_at:null,created_at:daysAgo(30-i)});
 const f=fixture({estimates:extra});
 const first=await f.run('quiet-quote-follow-up');
 assert.equal(first.drafts.length,MAX_DUTY_DRAFTS);
 assert.equal(decodeDutyReceipt(first.run.reason).truncated,true);
 const second=await f.run('quiet-quote-follow-up');
 assert.deepEqual(second.drafts.map(d=>d.sourceId),extra.slice(MAX_DUTY_DRAFTS).map(q=>q.id),'only the quotes not yet asked about');
 assert.equal(decodeDutyReceipt(second.run.reason).truncated,false);
});

test('two quotes with the same wording are separate items, so the second is still followed up',async()=>{
 const same={client_id:C1,status:'sent',total_cents:5000,expires_at:null};
 const quoteA={...same,company_id:A,id:'q-a',sent_at:'2026-12-10T09:00:00.000Z',created_at:'2026-12-10T09:00:00.000Z'};
 const quoteB={...same,company_id:A,id:'q-b',sent_at:'2026-12-10T10:00:00.000Z',created_at:'2026-12-10T10:00:00.000Z'};
 const f=fixture({estimates:[quoteA]});
 const first=await f.run('quiet-quote-follow-up');
 assert.deepEqual(first.drafts.map(d=>d.sourceId),['q-a']);
 f.data.estimates=[quoteB];
 const second=await f.run('quiet-quote-follow-up');
 assert.equal(second.drafts[0]?.body,first.drafts[0].body,'the wording is identical');
 assert.deepEqual(second.drafts.map(d=>d.sourceId),['q-b'],'a different quote with the same wording is not a repeat');
});

test('two runs at the same time ask about each quote once between them',async()=>{
 const f=fixture();
 const [one,two]=await Promise.all([f.run('quiet-quote-follow-up'),f.run('quiet-quote-follow-up')]);
 const drafted=[...one.drafts,...two.drafts].map(d=>d.sourceId);
 assert.deepEqual(drafted,['q-quiet'],'only one of the two runs drafts the quote');
 const staged=[];
 for(const run of await f.store.listRuns(A)) staged.push(...(await f.store.listAudit(A,run.id)).filter(e=>e.data?.outcome==='staged'));
 assert.equal(staged.length,1);
});

test('a reminder the owner turned down is not asked again within seven days, but a changed balance is',async()=>{
 const f=fixture();
 const first=await f.run('overdue-reminders');
 assert.equal(first.status,'awaiting_approval');
 f.decide(first.pending.approvalId,'rejected');
 assert.equal(await f.resume(first.run.id,first.pending.draft),null);
 assert.equal(f.calls.approvals,1);
 const again=await f.run('overdue-reminders');
 assert.equal(again.status,'completed');
 assert.deepEqual(again.drafts,[]);
 assert.equal(f.calls.approvals,1,'no second approval request for the same reminder');
 f.data.invoices[0].outstanding='150.00';
 const changed=await f.run('overdue-reminders');
 assert.equal(changed.status,'awaiting_approval');
 assert.match(changed.pending.draft.body,/\$150\.00 is still outstanding/);
 assert.equal(f.calls.approvals,2);
});

test('the ported draft checks leave out records whose figures or dates do not hold',()=>{
 const now=NOW;
 assert.equal(DUTY_FACT_RULES.key,'team_duty.v1');
 assert.deepEqual(checkDraftFacts({quote_amount:-1,quote_sent_at:daysAgo(2),quote_expires_at:daysAgo(9)},DUTY_FACT_RULES).findings.map(f=>f.code),
  ['context_numeric_minimum','context_date_order_invalid']);
 // For quotes the open-quote filter already implies these facts; the checks are a backstop there.
 const q=dutyOutcome('quiet-quote-follow-up',[{rows:[{id:'q-good',clientId:C1,status:'sent',totalCents:10000,sentAt:daysAgo(5),expiresAt:daysAgo(-5)}],truncated:false}],now);
 assert.deepEqual(q.drafts.map(d=>d.sourceId),['q-good']);
 const invoices={rows:[
  {id:'i-good',invoiceNumber:'INV-1',clientId:C2,total:'250.00',outstanding:'200.00',currency:'AUD',status:'partial',issuedAt:daysAgo(40),dueAt:daysAgo(10)},
  {id:'i-over',invoiceNumber:'INV-2',clientId:C2,total:'100.00',outstanding:'150.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(40),dueAt:daysAgo(10)},
  {id:'i-backwards',invoiceNumber:'INV-3',clientId:C2,total:'100.00',outstanding:'50.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(5),dueAt:daysAgo(10)},
  {id:'i-bad-total',invoiceNumber:'INV-4',clientId:C2,total:'lots',outstanding:'50.00',currency:'AUD',status:'overdue',issuedAt:daysAgo(40),dueAt:daysAgo(9)},
 ],truncated:false};
 const all=[];
 let rows=invoices.rows;
 // The finance duty drafts one reminder a run; take them one at a time by skipping what was drafted.
 for(let i=0;i<rows.length;i++){
  const out=dutyOutcome('overdue-reminders',[{rows,truncated:false}],now,d=>all.includes(d.sourceId));
  if(!out.drafts.length) break;
  all.push(out.drafts[0].sourceId);
 }
 assert.deepEqual(all,['i-good'],'owing more than the total, due before issue or an unreadable total is never drafted');
});

test('finance duty agrees with canonical overdue status and date rules',()=>{
 const row={id:'due',clientId:C2,invoiceNumber:'INV-1',outstanding:'20.00',currency:'AUD',dueAt:daysAgo(1)};
 const drafts=(input)=>dutyOutcome('overdue-reminders',[{rows:[input],truncated:false}],NOW).drafts;
 for(const status of ['sent','partial','overdue']) assert.equal(drafts({...row,status}).length,1,status);
 for(const status of ['draft','paid','void']) assert.equal(drafts({...row,status}).length,0,status);
 for(const dueAt of [daysAgo(-1),daysAgo(0),null]) assert.equal(drafts({...row,status:'overdue',dueAt}).length,0);
 assert.equal(drafts({...row,status:'partial',outstanding:'0.00'}).length,0);
});

test('canonical duty reads refuse malformed rows and duplicate logical records before drafting',()=>{
 const quote={id:'q',clientId:C1,status:'sent',totalCents:100,sentAt:daysAgo(5),expiresAt:null};
 const list=rows=>({rows,truncated:false});
 assert.equal(dutyOutcome('quiet-quote-follow-up',[list([quote])],NOW).drafts.length,1);
 for(const bad of [null,[],{status:'sent'},{...quote,id:' '},quote,{...quote,totalCents:200}])
  assert.equal(dutyOutcome('quiet-quote-follow-up',[list([quote,bad])],NOW),null);
 const invoice={id:'i',clientId:C2,status:'overdue',outstanding:'10.00',dueAt:daysAgo(1),currency:'AUD'};
 assert.equal(dutyOutcome('overdue-reminders',[list([invoice,invoice])],NOW),null);
 assert.equal(dutyOutcome('quiet-quote-follow-up',[list([quote])],new Date(NaN)),null);
});

test('Operations refuses ambiguous staff identities rather than reporting false off-roster findings',()=>{
 const list=rows=>({rows,truncated:false});
 const visit={id:'v',status:'scheduled',assignedUserId:'u'};
 for(const staff of [[null],[{isActive:true}],[{id:'u',isActive:true},{id:'u',isActive:false}]])
  assert.equal(dutyOutcome('morning-schedule-brief',[list([visit]),list([]),list(staff)],NOW),null);
 assert.deepEqual(dutyOutcome('morning-schedule-brief',[list([visit]),list([]),list([{id:'u',isActive:true}])],NOW).findings,[]);
});

test('duplicate quote rows stop the canonical runtime before any draft is staged',async()=>{
 const quote={company_id:A,id:'q-dup',client_id:C1,status:'sent',total_cents:100,sent_at:daysAgo(5),expires_at:null,created_at:daysAgo(6)};
 const f=fixture({estimates:[quote,quote]});
 assert.equal(await f.run('quiet-quote-follow-up'),null);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'failed');
 assert.ok(!(await f.store.listAudit(A,run.id)).some(e=>e.data?.outcome==='staged'));
});


test('revoked owner authority during repeat history lookup prevents claim and approval',async()=>{
 const claims=createMemoryDutyItemClaims();
 let f,claimCalls=0;
 const adapter={
  ...claims,
  async recent(...args){const seen=await claims.recent(...args);f.state.owner=false;return seen;},
  async claim(...args){claimCalls++;return claims.claim(...args);},
 };
 f=fixture({}, {dutyClaims:adapter});
 assert.equal(await f.run('overdue-reminders'),null);
 assert.equal(claimCalls,0);
 assert.equal(f.calls.approvals,0);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'cancelled');
});

test('revocation while acquiring a duty claim releases the unattempted claim and never asks for approval',async()=>{
 const claims=createMemoryDutyItemClaims();
 let f,withdraw=true,releases=0;
 const adapter={
  ...claims,
  async claim(...args){const won=await claims.claim(...args);if(won&&withdraw)f.state.paid=false;return won;},
  async release(...args){releases++;return claims.release(...args);},
 };
 f=fixture({}, {dutyClaims:adapter});
 assert.equal(await f.run('overdue-reminders'),null);
 assert.equal(f.calls.approvals,0);
 assert.equal(releases,1);
 assert.equal((await claims.recent(A,'overdue-reminders',REPEAT_DRAFT_DAYS,NOW)).size,0);
 const [run]=await f.store.listRuns(A);
 assert.equal(run.status,'cancelled');
 withdraw=false;f.state.paid=true;
 assert.equal((await f.run('overdue-reminders'))?.status,'awaiting_approval');
 assert.equal(f.calls.approvals,1);
});

test('authority revoked while reading an approval cannot resume a waiting draft',async()=>{
 const f=fixture();
 const first=await f.run('overdue-reminders');
 assert.equal(first?.status,'awaiting_approval');
 f.decide(first.pending.approvalId,'approved');
 f.state.afterApprovalRead=()=>{f.state.owner=false;};
 assert.equal(await f.resume(first.run.id,first.pending.draft),null);
 assert.equal((await f.store.getRun(A,first.run.id)).status,'cancelled');
 const audit=await f.store.listAudit(A,first.run.id);
 assert.ok(!audit.some(e=>e.data?.toolId==='customer_messages.draft'&&e.data?.outcome==='staged'));
});

test('revocation while resolving roster after a claim cannot stage a draft',async()=>{
 const claims=createMemoryDutyItemClaims();
 let f,claimed=false;
 f=fixture({}, {dutyClaims:{...claims,async claim(...args){const won=await claims.claim(...args);if(won)claimed=true;return won;}}});
 const resolve=async()=>{const assignment=await f.resolveFor('overdue-reminders')();if(claimed)f.state.owner=false;return assignment;};
 assert.equal(await f.runtime.runTeamDuty(A,'overdue-reminders',{},f.authorize,resolve),null);
 assert.equal(f.calls.approvals,0);
 assert.equal((await claims.recent(A,'overdue-reminders',REPEAT_DRAFT_DAYS,NOW)).size,0);
 assert.equal((await f.store.listRuns(A))[0].status,'cancelled');
});
