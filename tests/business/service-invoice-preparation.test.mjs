import test from "node:test";
import assert from "node:assert/strict";
import { createServiceInvoice, inspectServiceInvoicePreparation } from "../../server/modules/business/service-invoice-store.mjs";

const company="10000000-0000-4000-8000-000000000001";
const quoteId="2abcdef0-0000-4000-8000-000000000001";
const jobId="30000000-0000-4000-8000-000000000001";
const clientId="40000000-0000-4000-8000-000000000001";
const invoiceId="50000000-0000-4000-8000-000000000001";
const quote={id:quoteId,client_id:clientId,work_order_id:jobId,status:"approved",currency:"AUD",subtotal_cents:1000,tax_cents:100,total_cents:1100};
const job={status:"completed",client_id:clientId,currency:"AUD",total_cents:1100};
const invoice={id:invoiceId,companyId:company,quoteId,workOrderId:jobId};
function fixture({q=quote,j=job,existing=null}={}) {
 const calls=[];
 const client={async query(sql,params) {
  calls.push({sql,params});
  assert.equal(params[0],company);
  if(sql.startsWith("SELECT")&&sql.includes("FROM estimates")) {assert.equal(params[1].toLowerCase(),quoteId);return {rows:q?[q]:[]};}
  if(sql.startsWith("SELECT")&&sql.includes("FROM service_invoices")) {assert.equal(params[1].toLowerCase(),quoteId);return {rows:existing?[existing]:[]};}
  if(sql.startsWith("SELECT")&&sql.includes("FROM work_orders")) {assert.equal(params[1],jobId);return {rows:j?[j]:[]};}
  if(sql.startsWith("INSERT INTO service_invoices")) {assert.deepEqual([params[0],params[1].toLowerCase(),...params.slice(2)],[company,quoteId,jobId,clientId,"AUD",1000,100,1100,null]);return {rows:[invoice]};}
  throw Error("Unexpected SQL");
 }};
 return {client,calls};
}

test("eligible preview requires approval and never writes",async()=>{
 const {client,calls}=fixture();
 const result=await inspectServiceInvoicePreparation(client,company,quoteId);
 assert.deepEqual(result,{status:"approval_required",evidence:{quoteId,jobId,clientId,currency:"AUD",subtotalCents:1000,taxCents:100,totalCents:1100}});
 assert.ok(Object.isFrozen(result.evidence));
 assert.ok(Object.isFrozen(result));
 assert.equal(calls.length,3);
 assert.ok(calls.every(c=>c.sql.startsWith("SELECT")));
 assert.match(calls[0].sql,/FOR UPDATE$/);
 assert.match(calls[2].sql,/FOR UPDATE$/);
});
test("canonical create uses identical reads then inserts",async()=>{
 const preview=fixture(),create=fixture();
 await inspectServiceInvoicePreparation(preview.client,company,quoteId);
 assert.deepEqual(await createServiceInvoice(create.client,company,quoteId),{created:true,invoice});
 assert.deepEqual(create.calls.slice(0,3),preview.calls);
 assert.equal(create.calls.length,4);
});
test("existing invoice is replayed without job lookup or duplicate insertion",async()=>{
 const preview=fixture({existing:invoice}),create=fixture({existing:invoice});
 assert.deepEqual(await inspectServiceInvoicePreparation(preview.client,company,quoteId),{status:"existing",invoiceId});
 assert.deepEqual(await createServiceInvoice(create.client,company,quoteId),{created:false,invoice});
 assert.equal(preview.calls.length,2);
 assert.deepEqual(create.calls,preview.calls);
});
test("unavailable or ineligible records cannot create an invoice",async()=>{
 for(const [input,expected,error] of [
  [{q:null},{status:"unavailable"},null],
  [{q:{...quote,status:"draft"}},{status:"blocked",reason:"approved_quote_required"},/Approved quote/],
  [{q:{...quote,work_order_id:null}},{status:"blocked",reason:"approved_quote_required"},/Approved quote/],
  [{j:null},{status:"blocked",reason:"completed_matching_job_required"},/Completed matching job/],
  [{j:{...job,status:"in_progress"}},{status:"blocked",reason:"completed_matching_job_required"},/Completed matching job/],
  [{j:{...job,client_id:invoiceId}},{status:"blocked",reason:"completed_matching_job_required"},/Completed matching job/],
  [{j:{...job,currency:"USD"}},{status:"blocked",reason:"completed_matching_job_required"},/Completed matching job/],
  [{j:{...job,total_cents:999}},{status:"blocked",reason:"completed_matching_job_required"},/Completed matching job/],
 ]) {
  const p=fixture(input),c=fixture(input);
  assert.deepEqual(await inspectServiceInvoicePreparation(p.client,company,quoteId),expected);
  if(error) await assert.rejects(createServiceInvoice(c.client,company,quoteId),error);
  else assert.equal(await createServiceInvoice(c.client,company,quoteId),null);
  assert.deepEqual(c.calls,p.calls);
  assert.ok(c.calls.every(call=>call.sql.startsWith("SELECT")));
 }
});
test("invalid IDs and due date are rejected before query",async()=>{
 const {client,calls}=fixture();
 await assert.rejects(inspectServiceInvoicePreparation(client,"wrong",quoteId),/Invalid record identity/);
 await assert.rejects(inspectServiceInvoicePreparation(client,company,"wrong"),/Invalid record identity/);
 await assert.rejects(createServiceInvoice(client,company,quoteId,new Date(NaN)),/Invalid due date/);
 assert.equal(calls.length,0);
});


test("preview and creation reject malformed canonical financial evidence identically without writes",async()=>{
 for(const patch of [{subtotal_cents:-1},{subtotal_cents:999},{subtotal_cents:1000.5},{tax_cents:NaN},{subtotal_cents:"1000"},{subtotal_cents:2147483647,tax_cents:1,total_cents:2147483648},{currency:"aud"}]){
  const q={...quote,...patch};
  const j={...job,total_cents:q.total_cents,currency:q.currency};
  const p=fixture({q,j}),c=fixture({q,j});
  await assert.rejects(inspectServiceInvoicePreparation(p.client,company,quoteId),/Invalid invoice preparation amounts/);
  await assert.rejects(createServiceInvoice(c.client,company,quoteId),/Invalid invoice preparation amounts/);
  assert.deepEqual(c.calls,p.calls);
  assert.ok(c.calls.every(call=>call.sql.startsWith("SELECT")));
 }
});
test("preview and creation reject a mismatched quote identity before any insert",async()=>{
 const q={...quote,id:invoiceId};
 const p=fixture({q}),c=fixture({q});
 await assert.rejects(inspectServiceInvoicePreparation(p.client,company,quoteId),/Invalid record identity/);
 await assert.rejects(createServiceInvoice(c.client,company,quoteId),/Invalid record identity/);
 assert.deepEqual(c.calls,p.calls);
 assert.ok(c.calls.every(call=>call.sql.startsWith("SELECT")));
});

test("same quote UUID accepts mixed or uppercase input and preserves existing replay",async()=>{
 for(const requestedId of [quoteId.toUpperCase(),quoteId.replace("abcd","ABcd")]) {
  const preview=fixture(),create=fixture(),replay=fixture({existing:invoice});
  assert.notEqual(requestedId,quoteId);
  const p=await inspectServiceInvoicePreparation(preview.client,company,requestedId);
  assert.equal(p.status,"approval_required");
  assert.equal(p.evidence.quoteId,quoteId);
  assert.deepEqual(await createServiceInvoice(create.client,company,requestedId),{created:true,invoice});
  assert.deepEqual(create.calls.slice(0,3),preview.calls);
  assert.deepEqual(await createServiceInvoice(replay.client,company,requestedId),{created:false,invoice});
  assert.equal(replay.calls.length,2);
  assert.ok(replay.calls.every(call=>call.sql.startsWith("SELECT")));
 }
});

test('canonical desk existing invoice is current-record reconciliation rather than original due-date creation receipt',async()=>{
 const current={...invoice,status:'sent',dueAt:new Date('2027-02-01T00:00:00Z'),paidCents:0};
 const c=fixture({existing:current});
 assert.deepEqual(await createServiceInvoice(c.client,company,quoteId,new Date('2027-03-01T00:00:00Z')),{created:false,invoice:current});
 assert.equal(c.calls.length,2);assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
});
