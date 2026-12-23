import test from 'node:test';
import assert from 'node:assert/strict';
import {composeWorkforceRuntime,setActiveWorkforceRuntime} from '../../server/workforce/runtime/compose.ts';
import {createMemoryRunStore} from '../../server/workforce/runtime/store.ts';
import {createControlState,seedControls,pauseAgent} from '../../server/workforce/runtime/controls.ts';
import {createPaidFrontDeskDispatch} from '../../server/infrastructure/front-desk/paid-dispatch.ts';
import {role as booking} from '../../server/workforce/catalogue/roles/front-desk-booking-coordinator.ts';
import {role as quote} from '../../server/workforce/catalogue/roles/front-desk-quote-intake.ts';
import {reviewAgent,selectSiteReview,decodeReviewSummary} from '../../server/infrastructure/front-desk/site-team-review.ts';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const C='33333333-3333-4333-8333-333333333333', D='44444444-4444-4444-8444-444444444444';
const E='55555555-5555-4555-8555-555555555555', F='66666666-6666-4666-8666-666666666666';
const principal={kind:'front_desk_site',companyId:A,connectionId:C,siteId:'site-a',pairingRevision:'1767225600.000000'};
function fixture(){
 const row=(agentId,roleId,teamId,permissions=[])=>({companyId:A,agentId,roleId,teamId,status:'active',autonomy:'suggest',permissions,channels:['web']});
 return [row('operations-lead','operations-team-lead','operations'),row('booking','front-desk-booking-coordinator','operations',['booking_requests.list']),
 row('sales-lead','sales-team-lead','sales'),row('quote','front-desk-quote-intake','sales',['estimates.list'])];
}
test('fixed review mapping, unique active lead and explicit specialist permission',()=>{
 const agents=fixture();
 assert.equal(selectSiteReview('front-desk-booking-coordinator','Review waitlisted bookings'),'waitlisted_bookings');
 assert.equal(selectSiteReview('front-desk-booking-coordinator','Delete bookings'),null);
 assert.deepEqual(reviewAgent(A,agents,'waitlisted_bookings'),{leadId:'operations-lead',agentId:'booking'});
 assert.equal(reviewAgent(B,agents,'waitlisted_bookings'),null);
 assert.equal(reviewAgent(A,[...agents,agents[1]],'waitlisted_bookings'),null);
 agents[0].status='paused';assert.equal(reviewAgent(A,agents,'waitlisted_bookings'),null);
 agents[0].status='active';agents[1].permissions=[];assert.equal(reviewAgent(A,agents,'waitlisted_bookings'),null);
 assert.equal(decodeReviewSummary('site_review:waitlisted_bookings:21:complete'),null);
});
test('actual shared engine executes bounded canonical reads and reuses site-bound receipts, with zero model calls',async()=>{
 const store=createMemoryRunStore(),agents=fixture();
 let bookings=0,quotes=0,allowed=true,withdraw=false;
 let controlState=createControlState();
 const controls={state:()=>controlState};
 const runtime=composeWorkforceRuntime({store,controls,catalogue:new Map([[booking.id,booking],[quote.id,quote]]),
  approvalService:{async gateAction(){throw Error('unexpected approval');},async getApproval(){return null;},async markExecuted(){return null;}},
  readStore:{
   async listBookings(company,query){bookings++;assert.equal(company,A);assert.equal(query.status,'waitlisted');
    if(withdraw)allowed=false;
    return [{companyId:A,id:'private-booking',contactName:'Private customer',appointmentDate:'2026-12-18',appointmentTime:'10:00',duration:30,serviceName:'Service',status:'waitlisted'},
     {companyId:B,id:'foreign',contactName:'Foreign customer'}];},
   async getBooking(){return null;},async listInvoices(){return [];},async getInvoice(){return null;},async listPayments(){return [];}
  },tenantReads:{async run(company,fn){assert.equal(company,A);return fn({async query(sql,values){
   quotes++;assert.match(sql,/FROM estimates/);assert.equal(values[0],A);assert.ok(values.includes('draft'));
   return {rows:[{company_id:A,id:'private-quote',client_id:'private-client',status:'draft',total_cents:1}],rowCount:1};
  }});}},redact:value=>value});
 setActiveWorkforceRuntime(runtime);
 try{
  const dispatch=createPaidFrontDeskDispatch(async company=>agents.filter(a=>a.companyId===company));
  const send=(command,p=principal)=>dispatch({principal:p,command,authorize:async()=>allowed});
  const start={kind:'team.start',requestId:E,role:'front-desk-booking-coordinator',text:'Review waitlisted bookings'};
  const first=await send(start);
  assert.equal(first?.state,'completed');assert.deepEqual(first.summary,{review:'waitlisted_bookings',count:1,truncated:false});
  assert.equal(first.usage.tokens_in,0);assert.equal(first.usage.tokens_out,0);assert.equal(bookings,1);
  assert.doesNotMatch(JSON.stringify(first),/private-booking|Private customer/);
  assert.deepEqual(await send(start),first);assert.equal(bookings,1);
  assert.deepEqual(await send({kind:'team.lookup',requestId:E}),first);
  assert.deepEqual(await send({kind:'team.status',runId:first.runId}),first);
  agents[1].permissions=[];
  for(const command of [start,{kind:'team.lookup',requestId:E},{kind:'team.status',runId:first.runId}])assert.equal(await send(command),null);
  assert.equal(bookings,1);
  agents[1].permissions=['booking_requests.list'];
  agents[0].status='paused';
  assert.equal(await send({kind:'team.status',runId:first.runId}),null);
  agents[0].status='active';
  agents[0].agentId='replacement-lead';
  assert.equal(await send({kind:'team.lookup',requestId:E}),null);
  agents[0].agentId='operations-lead';
  assert.deepEqual(await send(start),first);
  controlState=seedControls(controlState,A,[{agentId:'operations-lead',status:'active'}]);
  const paused=pauseAgent(controlState,A,'operations-lead',{kind:'human',userId:'owner'});
  assert.equal(paused.ok,true);controlState=paused.state;
  assert.equal(await send({kind:'team.status',runId:first.runId}),null);
  assert.equal(await send(start),null);assert.equal(bookings,1);
  controlState=createControlState();
  assert.deepEqual(await send(start),first);
  assert.equal(await send({kind:'team.status',runId:first.runId},{...principal,connectionId:D}),null);
  assert.equal(await send({kind:'team.status',runId:first.runId},{...principal,companyId:B}),null);
  assert.equal(await send({...start,role:'front-desk-quote-intake',text:'Review draft quotes'}),null);
  const second=await send({kind:'team.start',requestId:F,role:'front-desk-quote-intake',text:'Review draft quotes'});
  assert.equal(second?.state,'completed');assert.deepEqual(second.summary,{review:'draft_quotes',count:1,truncated:false});assert.equal(quotes,1);
  agents[1].status='paused';
  const next={...start,requestId:'77777777-7777-4777-8777-777777777777'};
  assert.equal(await send(next),null);assert.equal(bookings,1);
  agents[1].status='active';withdraw=true;
  assert.equal(await send(next),null);assert.equal(bookings,2);
  assert.equal(await send({kind:'team.lookup',requestId:next.requestId}),null);
  allowed=true;const cancelled=await send({kind:'team.lookup',requestId:next.requestId});
  assert.equal(cancelled?.state,'cancelled');assert.equal(cancelled.summary,undefined);
 }finally{setActiveWorkforceRuntime(null);}
});
