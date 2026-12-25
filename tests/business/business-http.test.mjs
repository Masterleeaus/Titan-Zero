import {PaymentOverBalanceError,PaymentHistoryRefusal,PaymentAlreadyReversed} from '../../server/modules/business/invoice-lifecycle.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {businessHandler,BusinessHttpError} from '../../server/modules/business/business-http.mjs';
import {unchangedBusinessRow,isUnchangedBusinessRow} from '../../server/modules/business/business-mutation-result.mjs';
const company='00000000-0000-4000-8000-000000000001';
const record='00000000-0000-4000-8000-000000000002';
const other='00000000-0000-4000-8000-000000000003';
function setup(options={}){
 const calls=[], logs=[];
 const actor={id:'actor',companyId:company,role:'owner'};
 const req={user:actor,body:{companyId:other}};
 const res={statusCode:0,body:null,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
 const client={async query(sql,args){
  if(sql.includes('business_actor_role')){calls.push(['role',args]);return {rows:[{role:options.role===undefined?'owner':options.role}]};}
  if(sql.includes('business_append_audit')){calls.push(['audit',args]);if(options.auditError)throw options.auditError;return {rows:[]};}
  throw Error('Unexpected query');
 }};
 const handler=businessHandler({
  transact:async(co,work)=>{calls.push(['begin',co]);try{const value=await work(client);calls.push(['commit']);return value;}catch(e){calls.push(['rollback']);throw e;}},
  parse:options.parse??(()=>({})),
  run:async(c,co,i)=>{assert.equal(c,client);calls.push(['run',co,i]);if(options.runError)throw options.runError;return options.notFound?null:options.result??{id:record};},
  action:options.read?null:options.action??'business.job.create',resource:options.resource??(data=>data.id),shouldAudit:options.shouldAudit,requiredRole:options.requiredRole,paidPlan:options.paidPlan,log:e=>logs.push(e)
 });
 return {req,res,handler,calls,logs,client};
}
async function invoke(s){await s.handler(s.req,s.res);return s;}
test('missing authentication and missing tenant fail before transaction',async()=>{
 let s=setup();delete s.req.user;await invoke(s);assert.equal(s.res.statusCode,401);assert.deepEqual(s.calls,[]);
 s=setup();delete s.req.user.companyId;await invoke(s);assert.equal(s.res.statusCode,403);assert.deepEqual(s.calls,[]);
});
test('request tenant cannot override authenticated company; receipt precedes commit',async()=>{
 const s=await invoke(setup());assert.equal(s.res.statusCode,200);
 assert.deepEqual(s.calls,[['begin',company],['role',[company,'actor']],['run',company,{}],['audit',[company,'actor','business.job.create',record]],['commit']]);
});
test('stale owner claim and ordinary member denied by current membership',async()=>{
 for(const role of [null,'member']){const s=await invoke(setup({role}));assert.equal(s.res.statusCode,403);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','rollback']);}
});
test('an exact owner-only boundary rejects admins and admits the current owner',async()=>{
 const admin=await invoke(setup({role:'admin',requiredRole:'owner',read:true}));
 assert.equal(admin.res.statusCode,403);
 assert.deepEqual(admin.calls.map(x=>x[0]),['begin','role','rollback']);
 const owner=await invoke(setup({role:'owner',requiredRole:'owner',read:true}));
 assert.equal(owner.res.statusCode,200);
 assert.deepEqual(owner.calls.map(x=>x[0]),['begin','role','run','commit']);
});
test('admin read is authorized and produces no mutation receipt',async()=>{
 const s=await invoke(setup({role:'admin',read:true}));assert.equal(s.res.statusCode,200);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','commit']);
});
test('validation failure and missing record never produce a receipt',async()=>{
 let s=await invoke(setup({parse:()=>{throw new BusinessHttpError(400,'Invalid business request');}}));assert.equal(s.res.statusCode,400);assert.deepEqual(s.calls,[]);
 s=await invoke(setup({notFound:true}));assert.equal(s.res.statusCode,404);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','rollback']);
});
test('audit failure rolls back operation and hides sensitive database text',async()=>{
 const s=await invoke(setup({auditError:Object.assign(Error('private data'),{code:'XX000'})}));assert.equal(s.res.statusCode,500);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','audit','rollback']);assert.deepEqual(s.res.body,{error:'Business operation failed'});assert.deepEqual(s.logs,[{name:'Error',code:'XX000'}]);
});
test('invalid receipt identity rolls back before audit',async()=>{
 const s=await invoke(setup({resource:()=>null}));assert.equal(s.res.statusCode,500);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','rollback']);
});
test('domain conflicts and SQL constraint errors produce 409 without raw details',async()=>{
 for(const error of [Error('Payment exceeds remaining balance'),Object.assign(Error('private constraint'),{code:'23505'})]){const s=await invoke(setup({runError:error}));assert.equal(s.res.statusCode,409);assert.deepEqual(s.res.body,{error:'Business record conflict'});assert.equal(s.calls.at(-1)[0],'rollback');}
});

test('explicit idempotent replay commits without a duplicate mutation receipt',async()=>{
 const replay=await invoke(setup({result:{id:record,created:false},shouldAudit:data=>data.created!==false}));
 assert.equal(replay.res.statusCode,200);
 assert.deepEqual(replay.res.body,{data:{id:record,created:false}});
 assert.deepEqual(replay.calls.map(x=>x[0]),['begin','role','run','commit']);
 const fresh=await invoke(setup({result:{id:record,created:true},shouldAudit:data=>data.created!==false}));
 assert.deepEqual(fresh.calls.map(x=>x[0]),['begin','role','run','audit','commit']);
 const defaultAudit=await invoke(setup({result:{id:record,created:false}}));
 assert.deepEqual(defaultAudit.calls.map(x=>x[0]),['begin','role','run','audit','commit']);
});
test('replay still requires live owner or admin membership',async()=>{
 const s=await invoke(setup({role:'member',result:{id:record,created:false},shouldAudit:data=>data.created!==false}));
 assert.equal(s.res.statusCode,403);
 assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','rollback']);
});

test('locked no-op returns the identical JSON row without a second mutation receipt',async()=>{
 const row={id:record,companyId:company,status:'completed'};
 assert.equal(isUnchangedBusinessRow(row),false);
 assert.equal(unchangedBusinessRow(row),row);
 assert.equal(isUnchangedBusinessRow(row),true);
 assert.equal(JSON.stringify(row),JSON.stringify({id:record,companyId:company,status:'completed'}));
 const s=await invoke(setup({result:row}));
 assert.equal(s.res.statusCode,200);
 assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','commit']);
 assert.deepEqual(s.res.body,{data:{id:record,companyId:company,status:'completed'}});
 const denied=await invoke(setup({result:row,role:'member'}));
 assert.equal(denied.res.statusCode,403);
 assert.deepEqual(denied.calls.map(x=>x[0]),['begin','role','rollback']);
});
test('client-shaped or ordinary records cannot suppress mutation receipts',async()=>{
 const row={id:record,unchanged:true};
 assert.equal(isUnchangedBusinessRow(row),false);
 const s=await invoke(setup({result:row}));
 assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','audit','commit']);
});

test('known lifecycle conflicts return safe actionable codes and rollback without receipt',async()=>{
 for(const [message,code] of [['Schedule job before recording visit activity','JOB_NOT_SCHEDULED'],['Start job before completing visit','JOB_NOT_STARTED'],['Completion evidence required','COMPLETION_EVIDENCE_REQUIRED']]){
  const s=await invoke(setup({runError:Error(message)}));
  assert.equal(s.res.statusCode,409);
  assert.equal(s.res.body.code,code);
  assert.equal(typeof s.res.body.error,'string');
  assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','rollback']);
 }
});

test('typed over-balance refusal reports that payment was not recorded after rollback',async()=>{
 const s=await invoke(setup({runError:new PaymentOverBalanceError()}));
 assert.equal(s.res.statusCode,409);
 assert.deepEqual(s.res.body,{error:'Payment was not recorded because it exceeds the remaining balance.',code:'PAYMENT_EXCEEDS_BALANCE'});
 assert.equal(s.calls.at(-1)[0],'rollback');
});
test('a paid-plan action checks the plan after the role and before any work',async()=>{
 const seen=[];
 const paid=async (co,client)=>{seen.push([co,client]);return true;};
 const ok=await invoke(setup({paidPlan:paid}));
 assert.equal(ok.res.statusCode,200);assert.deepEqual(seen,[[company,ok.client]]);
 for(const paidPlan of [async()=>false,async()=>{throw Error('db down');},async()=>'yes']){
  const s=await invoke(setup({paidPlan}));
  assert.equal(s.res.statusCode,402);assert.equal(s.res.body.code,'PAID_PLAN_REQUIRED');
  assert.match(s.res.body.error,/Assistant and Agent Teams plans/);
  assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','rollback'],'no work and no audit without a plan');
 }
 const member=await invoke(setup({role:'member',paidPlan:async()=>{throw Error('must not be asked');}}));
 assert.equal(member.res.statusCode,403,'role is checked first, so plan status is not revealed to members');
 const none=await invoke(setup({paidPlan:null}));assert.equal(none.res.statusCode,200);
});

test('only typed payment-history refusal on the recording route attests definitive no-write',async()=>{
 for(const [reason,code] of [['unverified','PAYMENT_LEDGER_UNVERIFIED'],['limit','PAYMENT_HISTORY_LIMIT']]){
  const error=new PaymentHistoryRefusal(reason);
  const refused=await invoke(setup({action:'business.payment.record',runError:error}));
  assert.equal(refused.res.statusCode,409);
  assert.equal(refused.res.body.code,code);
  assert.equal(refused.res.body.paymentOutcome,'not_recorded');
  assert.deepEqual(refused.calls.map(x=>x[0]),['begin','role','run','rollback']);
  for(const options of [{action:'business.payment.record',runError:Error(error.message)},{runError:error}]){
   const ambiguous=await invoke(setup(options));
   assert.equal(ambiguous.res.statusCode,409);
   assert.equal(ambiguous.res.body.code,code);
   assert.equal(Object.hasOwn(ambiguous.res.body,'paymentOutcome'),false);
  }
 }
 assert.throws(()=>new PaymentHistoryRefusal('unknown'),TypeError);
});

test('only the typed exact recorded-then-reversed outcome on payment recording attests reversal',async()=>{
 const error=new PaymentAlreadyReversed();
 const reversed=await invoke(setup({action:'business.payment.record',runError:error}));
 assert.equal(reversed.res.statusCode,409);
 assert.equal(reversed.res.body.code,'RECEIPT_REVERSED');
 assert.equal(reversed.res.body.paymentOutcome,'recorded_then_reversed');
 assert.deepEqual(reversed.calls.map(x=>x[0]),['begin','role','run','rollback']);
 for(const options of [{action:'business.payment.record',runError:Error(error.message)},{runError:error},{action:'business.payment.record',runError:new BusinessHttpError(409,'Reversed','RECEIPT_REVERSED')}]) {
  const ambiguous=await invoke(setup(options));
  assert.equal(Object.hasOwn(ambiguous.res.body,'paymentOutcome'),false);
 }
});

test('linked visit cancellation directs owner to canonical booking and rolls back without audit',async()=>{const s=await invoke(setup({action:'business.visit.transition',runError:Object.assign(Error('Cancel the linked booking first'),{code:'23514'})}));assert.equal(s.res.statusCode,409);assert.equal(s.res.body.code,'LINKED_BOOKING_CANCEL_REQUIRED');assert.match(s.res.body.error,/Bookings/);assert.deepEqual(s.calls.map(x=>x[0]),['begin','role','run','rollback']);});
