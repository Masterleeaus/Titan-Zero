import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyInvoiceCreation, readPaymentJournal, persistPaymentJournal, clearPaymentJournal, executePaymentAttempt, definitivePaymentRefusal, requireFreshPaymentInvoice, verifiedInvoiceReceipts, verifiedInvoicePaymentInstructions, verifiedServicePaymentMethods, invoiceListPath, invoiceDetailPath, verifiedInvoice, invoiceExport, invoicePath, paymentMethodPath, paymentMethodSettingsPath, quoteInvoicePath, invoiceCandidates, duePayload, invoiceBalance, invoiceActions, canRecordPayment, paymentPayload, pendingPayment, paymentStorageKey, paymentReceipt } from "../../client/src/lib/business-invoice-form.ts";
const co="10000000-0000-4000-8000-000000000001", id="10000000-0000-4000-8000-000000000002", q="10000000-0000-4000-8000-000000000003", job="10000000-0000-4000-8000-000000000004", customer="10000000-0000-4000-8000-000000000005";
const invoice={id,companyId:co,quoteId:q,workOrderId:job,clientId:customer,status:"sent",currency:"AUD",subtotalCents:10000,taxCents:1000,totalCents:11000,paidCents:0,dueAt:null,issuedAt:null,paidAt:null};

const receiptEvidence={receivedOn:"2026-12-17",reference:"bank-entry-1",evidenceNote:"Matched cleared funds",confirmedReceived:true};
const makePayment=(i,amount,method,key)=>paymentPayload(i,amount,method,key,receiptEvidence);
test("invoice and payment settings routes reject arbitrary path segments",()=>{assert.equal(invoicePath(id,"payments"),"/api/desk/business/invoices/"+id+"/payments");assert.equal(invoicePath(id,"payment-instructions"),"/api/desk/business/invoices/"+id+"/payment-instructions");assert.equal(paymentMethodSettingsPath,"/api/desk/business/payment-methods");assert.equal(paymentMethodPath("bank_transfer"),paymentMethodSettingsPath+"/bank_transfer");assert.throws(()=>paymentMethodPath("card"));assert.equal(quoteInvoicePath(q),"/api/desk/business/quotes/"+q+"/invoice");assert.throws(()=>invoicePath("../x","status"));});
test("only matching approved completed work can create an invoice",()=>{const quotes=[{id:q,companyId:co,status:"approved",workOrderId:job,clientId:customer,currency:"AUD",totalCents:11000}],jobs=[{id:job,companyId:co,status:"completed",clientId:customer,currency:"AUD",totalCents:11000}];assert.equal(invoiceCandidates(quotes,jobs,[],co).length,1);assert.equal(invoiceCandidates(quotes,jobs,[invoice],co).length,0);assert.equal(invoiceCandidates(quotes,[{...jobs[0],status:"draft"}],[],co).length,0);assert.throws(()=>invoiceCandidates(quotes,[{...jobs[0],companyId:id}],[],co));});
test("due date must be valid and future",()=>{assert.deepEqual(duePayload(""),{dueAt:null});assert.throws(()=>duePayload("bad",0));assert.throws(()=>duePayload("2025-01-01T00:00:00Z",Date.parse("2026-01-01")));assert.equal(duePayload("2027-01-01T00:00:00Z",0).dueAt,"2027-01-01T00:00:00.000Z");});
test("invoice lifecycle hints refuse paid or invalid balances",()=>{assert.equal(invoiceBalance(invoice),11000);assert.deepEqual(invoiceActions({...invoice,status:"draft"},0),["issue","void"]);assert.deepEqual(invoiceActions({...invoice,status:"paid",paidCents:11000},0),[]);assert.deepEqual(invoiceActions({...invoice,dueAt:"2025-01-01"},Date.parse("2026-01-01")),["mark_overdue","void"]);assert.throws(()=>invoiceBalance({...invoice,paidCents:12000}));assert.equal(canRecordPayment({...invoice,status:"void"}),false);assert.throws(()=>invoiceBalance({...invoice,status:"partial",paidCents:0}));});
test("payments use integer cents, strict method, remaining balance and explicit receipt evidence",()=>{const p=makePayment(invoice,"12.34","payid","retry_1");assert.deepEqual(p,{amountCents:1234,currency:"AUD",method:"payid",idempotencyKey:"retry_1",...receiptEvidence});assert.ok(Object.isFrozen(p));for(const amount of ["0","-1","1e2","1.234","110.01"])assert.throws(()=>makePayment(invoice,amount,"cash","a"));assert.throws(()=>makePayment(invoice,"1","unknown","a"));for(const evidence of [{...receiptEvidence,receivedOn:"2026-02-30"},{...receiptEvidence,reference:" "},{...receiptEvidence,evidenceNote:" "},{...receiptEvidence,confirmedReceived:false}])assert.throws(()=>paymentPayload(invoice,"1","cash","evidence-key",evidence));});
test("uncertain payment preserves exact retry even if invoice balance changes",()=>{const p=makePayment(invoice,"110","cash","same-key");assert.deepEqual(pendingPayment(JSON.stringify(p),"AUD"),p);assert.throws(()=>pendingPayment(JSON.stringify(p),"USD"));assert.throws(()=>pendingPayment("{}", "AUD"));assert.notEqual(paymentStorageKey(co,id),paymentStorageKey(id,id));});
test("receipt confirms creation or exact replay, not a foreign invoice",()=>{const payment=makePayment(invoice,"110","cash","receipt");assert.equal(paymentReceipt({created:false,paymentId:q},invoice,payment),q);assert.equal(paymentReceipt({created:true,paymentId:q,invoice:{...invoice,status:"paid",paidCents:11000}},invoice,payment),q);assert.throws(()=>paymentReceipt({created:true,paymentId:q},invoice,payment));assert.throws(()=>paymentReceipt({created:true,paymentId:q,invoice:{...invoice,companyId:id}},invoice,payment));});

test("bounded invoice pages and exact reference retrieval",()=>{
 assert.equal(invoiceListPath(100),"/api/desk/business/invoices?limit=50&offset=100");
 for(const offset of [-1,100001,1.5,NaN])assert.throws(()=>invoiceListPath(offset));
 assert.equal(invoiceDetailPath(id),"/api/desk/business/invoices/"+id);
 assert.throws(()=>invoiceDetailPath("../status"));
 assert.equal(verifiedInvoice(invoice,co,id),invoice);
 assert.throws(()=>verifiedInvoice(invoice,job,id));
 assert.throws(()=>verifiedInvoice(invoice,co,q));
});
test("printable invoice export uses verified customer and integer server totals",()=>{
 const client={id:customer,companyId:co,name:"Example Customer"};
 const result=invoiceExport(invoice,client,new Date("2027-01-01T00:00:00Z"));
 assert.match(result,/Customer: Example Customer/);
 assert.match(result,/Total: AUD 110\.00/);
 assert.match(result,/Outstanding: AUD 110\.00/);
 assert.match(result,/Not proof of delivery/);
 assert.match(invoiceExport({...invoice,status:"draft"},client),/^DRAFT SERVICE INVOICE/);
 assert.match(invoiceExport({...invoice,status:"void"},client),/Outstanding: Not payable/);
 assert.throws(()=>invoiceExport(invoice,{...client,companyId:job}));
 assert.throws(()=>invoiceExport(invoice,{...client,id:job}));
 assert.throws(()=>invoiceExport({...invoice,totalCents:1},client));
});

test("issue-time direct instructions are scoped, validated and exported as customer handoff details",()=>{
 const payid={method:"payid",version:2,currency:"AUD",recipientName:"Example Cleaning Pty Ltd",payidValue:"accounts@example.test",bankBsb:null,bankAccountNumber:null,paymentTerms:"Use the invoice reference."};
 const bank={method:"bank_transfer",version:1,currency:"AUD",recipientName:"Example Cleaning Pty Ltd",payidValue:null,bankBsb:"123456",bankAccountNumber:"12345678",paymentTerms:""};
 const data={companyId:co,invoiceId:id,evidence:"configured",methods:[payid,bank]};
 const verified=verifiedInvoicePaymentInstructions(data,invoice);
 assert.equal(verified.evidence,"configured");assert.equal(verified.methods.length,2);
 const settings=verifiedServicePaymentMethods({companyId:co,methods:[{id:q,companyId:co,method:"payid",version:2,enabled:true,currency:"AUD",recipientName:"Example Cleaning Pty Ltd",payidValue:"accounts@example.test",bankBsb:null,bankAccountNumber:null,paymentTerms:"",verifiedBy:"owner-a",verifiedAt:"2026-12-18T00:00:00.000Z"}]},co);
 assert.equal(settings[0].verifiedBy,"owner-a");
 const copy=invoiceExport(invoice,{id:customer,companyId:co,name:"Example Customer"},new Date("2027-01-01T00:00:00Z"),[],verified.methods);
 assert.match(copy,/PayID: accounts@example\.test/);assert.match(copy,/BSB: 123-456/);assert.match(copy,/Account number: 12345678/);
 assert.match(copy,/Amount due: AUD 110\.00/);assert.ok(copy.includes("Payment reference: "+id));
 for(const bad of [{...data,companyId:job},{...data,invoiceId:q},{...data,methods:[payid,payid]},{...data,methods:[{...payid,currency:"USD"}]}])assert.throws(()=>verifiedInvoicePaymentInstructions(bad,invoice));
 assert.throws(()=>verifiedServicePaymentMethods({companyId:job,methods:[]},co));
});

const memoryStore=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};};
const actor="original-user",otherActor="another-user";
test("owned retry survives a new session but another user cannot read, replace or delete it",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","stable-key"),key=paymentStorageKey(co,id);
 persistPaymentJournal(invoice,actor,p,durable,legacy);
 const saved=durable.getItem(key);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,memoryStore()),p);
 assert.throws(()=>readPaymentJournal(invoice,otherActor,durable,legacy),/another or unverified session/);
 assert.throws(()=>persistPaymentJournal(invoice,otherActor,p,durable,legacy));
 assert.throws(()=>clearPaymentJournal(invoice,otherActor,p,durable,legacy));
 let calls=0;
 await assert.rejects(executePaymentAttempt(invoice,otherActor,null,durable,legacy,async()=>{calls++;return p;},async()=>{calls++;return q;}),/another or unverified session/);
 assert.equal(calls,0);assert.equal(durable.getItem(key),saved);
 const conflicting=makePayment(invoice,"20","cash","other-key");
 assert.throws(()=>persistPaymentJournal(invoice,actor,conflicting,durable,legacy));
 assert.throws(()=>clearPaymentJournal(invoice,actor,conflicting,durable,legacy));
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
});
test("unowned legacy or malformed journal never silently changes ownership or loses its key",()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","legacy-key"),key=paymentStorageKey(co,id);
 const raw=JSON.stringify(p);
 legacy.setItem(key,raw);
 assert.throws(()=>readPaymentJournal(invoice,actor,durable,legacy),/legacy payment/);
 assert.throws(()=>persistPaymentJournal(invoice,actor,p,durable,legacy));
 assert.equal(legacy.getItem(key),raw);assert.equal(durable.getItem(key),null);
 legacy.removeItem(key);
 for(const invalid of [raw,JSON.stringify({version:2,actorId:actor,companyId:co,invoiceId:id,payment:p}),JSON.stringify({version:1,actorId:actor,companyId:co,invoiceId:job,payment:p}),"null","not-json"]){
  durable.setItem(key,invalid);
  assert.throws(()=>readPaymentJournal(invoice,actor,durable,legacy));
  assert.throws(()=>persistPaymentJournal(invoice,actor,p,durable,legacy));
  assert.equal(durable.getItem(key),invalid);
 }
});
test("lost response preserves the exact key; explicit same-user retry clears only after receipt",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","payid","stable-key");
 let creates=0,sends=0;
 const create=async()=>{creates++;return p;};
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,create,async sent=>{sends++;assert.deepEqual(sent,p);throw Error("lost response");}),/lost response/);
 const reopened=memoryStore();assert.deepEqual(readPaymentJournal(invoice,actor,durable,reopened),p);
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,reopened,create,async()=>{sends++;return q;}),/Another payment/);
 assert.deepEqual(await executePaymentAttempt(invoice,actor,p,durable,reopened,create,async sent=>{sends++;assert.deepEqual(sent,p);return q;}),{receiptId:q,warning:null});
 assert.equal(readPaymentJournal(invoice,actor,durable,reopened),null);
 await assert.rejects(executePaymentAttempt(invoice,actor,p,durable,reopened,create,async()=>{sends++;return q;}),/changed in another tab/);
 assert.equal(creates,1);assert.equal(sends,2);
});
test("confirmed receipt is preserved as success when journal cleanup fails",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","stable-key");
 durable.removeItem=()=>{throw Error("storage disabled");};
 const result=await executePaymentAttempt(invoice,actor,null,durable,legacy,async()=>p,async()=>q);
 assert.equal(result.receiptId,q);
 assert.match(result.warning,/Payment recorded/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
});
test("storage errors refuse writes and stale balances require refreshed user review",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","stable-key");
 durable.setItem=()=>{throw Error("storage disabled");};let sends=0;
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,async()=>p,async()=>{sends++;return q;}),/storage disabled/);
 assert.equal(sends,0);
 assert.equal(requireFreshPaymentInvoice(invoice,invoice),invoice);
 assert.throws(()=>requireFreshPaymentInvoice(invoice,{...invoice,status:"partial",paidCents:1000}),/Invoice changed/);
 assert.throws(()=>requireFreshPaymentInvoice(invoice,{...invoice,companyId:job}));
});

test("receipt confirmation binds submitted amount and immutable invoice facts",()=>{
 const before={...invoice,status:"partial",paidCents:2000},p=makePayment(before,"10","cash","stable-key");
 const row={...before,paidCents:3000};
 const response=(changes={},created=true)=>({created,paymentId:q,invoice:{...row,...changes}});
 assert.equal(paymentReceipt(response(),before,p),q);
 assert.equal(paymentReceipt(response({paidCents:4000}),before,p),q);
 assert.equal(paymentReceipt(response({paidCents:11000,status:"paid"}),before,p),q);
 assert.equal(paymentReceipt({created:false,paymentId:q},before,p),q);
 for(const changes of [{paidCents:2000},{paidCents:2999},{paidCents:1000},{currency:"USD"},{subtotalCents:11000,totalCents:12000},{clientId:job},{quoteId:job},{workOrderId:q},{companyId:id},{id:q}])
  assert.throws(()=>paymentReceipt(response(changes),before,p),/not confirmed/);
 assert.throws(()=>paymentReceipt(response({paidCents:1000},false),before,p),/not confirmed/);
 assert.throws(()=>paymentReceipt(response(),before,{...p,currency:"USD"}),/not confirmed/);
});
test("contradictory created receipt preserves durable retry; valid exact-key replay clears it",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","stable-key");
 let sent=0;
 const create=async()=>p;
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,create,async payment=>{
  sent++;return paymentReceipt({created:true,paymentId:q,invoice},invoice,payment);
 }),/not confirmed/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
 const result=await executePaymentAttempt(invoice,actor,p,durable,legacy,async()=>{throw Error("must not create a new key");},async payment=>{
  sent++;assert.deepEqual(payment,p);return paymentReceipt({created:false,paymentId:q},invoice,payment);
 });
 assert.equal(result.receiptId,q);assert.equal(sent,2);
 assert.equal(readPaymentJournal(invoice,actor,durable,legacy),null);
});

test("confirmed over-balance refusal clears only the attempted journal and requires a new submission", async()=>{
 const actor="owner-1",durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"110","cash","original");
 persistPaymentJournal(invoice,actor,p,durable,legacy);
 let sends=0;
 const result=await executePaymentAttempt(invoice,actor,p,durable,legacy,async()=>{throw Error("cannot create a key");},async body=>{
  sends++;assert.deepEqual(body,p);return null;
 });
 assert.equal(sends,1);
 assert.equal(result.receiptId,null);
 assert.match(result.warning,/not recorded.*updated balance/i);
 assert.equal(readPaymentJournal(invoice,actor,durable,legacy),null);
 const partial={...invoice,paidCents:6000,status:"partial"};
 const remainder=makePayment(partial,"50","cash","corrected");
 assert.notEqual(remainder.idempotencyKey,p.idempotencyKey);
});

test("silent journal deletion failure keeps confirmed receipt and warns instead of allowing a new payment",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","stable-key");
 durable.removeItem=()=>{};
 const result=await executePaymentAttempt(invoice,actor,null,durable,legacy,async()=>p,async()=>q);
 assert.equal(result.receiptId,q);
 assert.match(result.warning,/Payment recorded/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,async()=>p,async()=>q),/Another payment/);
});

test("mounted invoice workspace isolates actor caches and validates response scope before clearing a payment",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx",import.meta.url),"utf8");
 for(const key of ["business-invoices","business-invoice-detail","business-quotes","business-jobs"])assert.ok(page.includes('queryKey:["'+key+'",companyId,actorId'));
 assert.ok(page.includes('queryKey:["invoice-customer",i.companyId,actorId,i.clientId]'));
 assert.match(page,/const response=await\(await apiRequest\("POST",invoicePath\(i.id,"payments"\),p,[^\n]+\n\s*verifyScope\(\{companyId:i.companyId,actorId\}\);\n\s*return paymentReceipt/);
 assert.match(page,/if\(scopeLost\)return <p role="alert">/);
 assert.match(page,/if\(scope\)verifyScope\(scope\);\n\s*return data/);
 assert.ok(page.includes('queryKey:["business-job-completion-review",companyId,actorId]'));
 assert.match(page,/{isOwner&&<PaymentMethodSettings companyId=\{companyId\} actorId=\{actorId\}\/>}/);
 assert.match(page,/An invoice keeps the instructions that were active when it was issued\./);
 assert.ok(page.includes('invoicePath(i.id,"payment-instructions")'));
});

test("invoice creation verifies selected immutable quote and fresh receipt, while existing replay retains original state",()=>{
 const selected={id:q,companyId:co,clientId:customer,workOrderId:job,status:"approved",currency:"AUD",subtotalCents:10000,taxCents:1000,totalCents:11000};
 const due="2027-01-01T00:00:00.000Z",draft={...invoice,status:"draft",dueAt:due};
 assert.deepEqual(verifyInvoiceCreation({created:true,invoice:draft},co,selected,due),{created:true,invoice:draft});
 assert.equal(verifyInvoiceCreation({created:true,invoice:{...draft,dueAt:"2027-01-01T11:00:00+11:00"}},co,selected,due).invoice.id,id);
 assert.equal(verifyInvoiceCreation({created:false,invoice},co,selected,due).created,false);
 for(const patch of [{id:"bad"},{companyId:job},{clientId:job},{workOrderId:q},{quoteId:job},{currency:"USD"},{taxCents:0,subtotalCents:11000},{status:"sent"},{dueAt:null},{issuedAt:due}]){
  assert.throws(()=>verifyInvoiceCreation({created:true,invoice:{...draft,...patch}},co,selected,due));
 }
 assert.throws(()=>verifyInvoiceCreation({created:false,invoice:{...invoice,clientId:job}},co,selected,due));
 assert.throws(()=>verifyInvoiceCreation({created:true,invoice:draft},co,{...selected,status:"draft"},due));
 assert.throws(()=>verifyInvoiceCreation({created:"yes",invoice:draft},co,selected,due));
});
test("mounted invoice creation pins selected quote, prevents duplicate clicks and refreshes job finances",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx",import.meta.url),"utf8");
 assert.ok(page.includes("verifyInvoiceCreation(result.data,companyId,op.quote,op.body.dueAt)"));
 assert.ok(page.includes("if(creating.current)return;"));
 assert.ok(page.includes("creating.current=true;create.mutate({quote,body})"));
 assert.ok(page.includes("onSettled:()=>{creating.current=false;}"));
 assert.ok(page.includes('queryKey:["business-job-financial",companyId,actorId]'));
});

test("receipt history is checked against the invoice on screen and listed once",()=>{
 const r1="10000000-0000-4000-8000-000000000006", r2="10000000-0000-4000-8000-000000000007";
 const paid={...invoice,status:"paid",paidCents:11000};
 const receipt=(id,amountCents,extra={})=>({id,amountCents,currency:"AUD",method:"payid",recordedAt:"2026-12-17T00:00:00.000Z",receivedOn:"2026-12-17",reference:"bank-entry-1",evidenceNote:"Matched cleared funds",recordedBy:"staff-1",...extra});
 const body=(i,receipts,extra={})=>({invoiceId:i.id,companyId:i.companyId,currency:i.currency,totalCents:i.totalCents,paidCents:i.paidCents,evidence:"recorded",receiptCount:receipts.length,receipts,...extra});
 const ok=verifiedInvoiceReceipts(body(paid,[receipt(r1,6000),receipt(r2,5000,{method:"cash"})]),paid);
 assert.equal(ok.evidence,"recorded");assert.deepEqual(ok.receipts.map(r=>r.id),[r1,r2]);
 assert.deepEqual(verifiedInvoiceReceipts(body(invoice,[]),invoice),{evidence:"recorded",receipts:[]});
 assert.deepEqual(verifiedInvoiceReceipts(body(paid,[],{evidence:"unverified",receiptCount:null,receipts:null}),paid),{evidence:"unverified",receipts:null});
 // A balance or scope that differs from the invoice on screen asks for a refresh, never a partial list.
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[receipt(r1,11000)],{paidCents:6000}),paid),/balance changed/);
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[receipt(r1,6000)]),paid),/balance changed/);
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[receipt(r1,11000)],{companyId:job}),paid),/company changed/);
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[receipt(r1,11000)],{invoiceId:q}),paid),/company changed/);
 for(const bad of [[receipt(r1,5500),receipt(r1,5500)],[receipt(r1,11000,{currency:"USD"})],[receipt(r1,11000,{method:"crypto"})],[receipt(r1,11000,{recordedAt:"bad"})],[receipt("../x",11000)],[receipt(r1,0),receipt(r2,11000)]])
  assert.throws(()=>verifiedInvoiceReceipts(body(paid,bad),paid),/unavailable/);
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[receipt(r1,11000)],{receiptCount:2}),paid),/unavailable/);
 assert.throws(()=>verifiedInvoiceReceipts(body(paid,[],{evidence:"unverified",receiptCount:null,receipts:[]}),paid),/unavailable/);
 assert.throws(()=>verifiedInvoiceReceipts(null,paid),/unavailable/);
});
test("printable export lists verified receipts only when they match the paid balance",()=>{
 const r1="10000000-0000-4000-8000-000000000006";
 const client={id:customer,companyId:co,name:"Example Customer"};
 const paid={...invoice,status:"paid",paidCents:11000,issuedAt:"2026-12-01T00:00:00.000Z",paidAt:"2026-12-17T00:00:00.000Z"};
 const receipts=[{id:r1,amountCents:11000,currency:"AUD",method:"bank_transfer",recordedAt:"2026-12-17T00:00:00.000Z",receivedOn:"2026-12-17",reference:"bank-entry-1",evidenceNote:"Matched cleared funds",recordedBy:"staff-1"}];
 assert.match(invoiceExport(paid,client,new Date("2027-01-01T00:00:00Z"),receipts),/- 2026-12-17 · bank transfer · AUD 110\.00 · reference bank-entry-1 · 10000000-0000-4000-8000-000000000006/);
 assert.match(invoiceExport(invoice,client,new Date("2027-01-01T00:00:00Z"),[]),/Recorded receipts: none/);
 assert.match(invoiceExport(paid,client,new Date("2027-01-01T00:00:00Z")),/Recorded receipts: not included/);
 assert.throws(()=>invoiceExport(paid,client,new Date(),[{...receipts[0],amountCents:6000}]),/does not match/);
});

test("history refusal requires exact 409 and definitive marker, never a generic conflict",()=>{
 const valid={error:"Reconcile the recorded receipts",code:"PAYMENT_LEDGER_UNVERIFIED",paymentOutcome:"not_recorded"};
 assert.deepEqual(definitivePaymentRefusal(409,valid),{kind:"not_recorded",reason:"unverified"});
 assert.deepEqual(definitivePaymentRefusal(409,{...valid,code:"PAYMENT_HISTORY_LIMIT"}),{kind:"not_recorded",reason:"limit"});
 assert.deepEqual(definitivePaymentRefusal(409,{error:"Payment exceeds balance",code:"PAYMENT_EXCEEDS_BALANCE"}),{kind:"not_recorded",reason:"balance"});
 for(const body of [null,[],{...valid,paymentOutcome:undefined},{...valid,paymentOutcome:"unknown"},{...valid,code:"PAYMENT_IDEMPOTENCY_CONFLICT"},{...valid,error:null},{...valid,code:"PAYMENT_EXCEEDS_BALANCE"}])
  assert.equal(definitivePaymentRefusal(409,body),undefined);
 assert.equal(definitivePaymentRefusal(500,valid),undefined);
});
test("definitive history refusal clears exact journal after lost response and reports the reason",async()=>{
 for(const [code,reason] of [["PAYMENT_LEDGER_UNVERIFIED",/reconcile/],["PAYMENT_HISTORY_LIMIT",/verification limit/]]){
  const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","history-key");
  let creates=0;const create=async()=>{creates++;return p;};
  await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,create,async()=>{throw Error("lost reply");}),/lost reply/);
  assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
  const body={error:"Refused",code,paymentOutcome:"not_recorded"};
  const result=await executePaymentAttempt(invoice,actor,p,durable,legacy,create,async sent=>{
   assert.deepEqual(sent,p);return definitivePaymentRefusal(409,body);
  });
  assert.equal(result.receiptId,null);assert.match(result.warning,reason);assert.equal(readPaymentJournal(invoice,actor,durable,legacy),null);assert.equal(creates,1);
 }
});
test("ambiguous history or scope change retains exact pending journal; cleanup failure warns",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","history-key");
 const create=async()=>p;
 const valid={error:"Refused",code:"PAYMENT_HISTORY_LIMIT",paymentOutcome:"not_recorded"};
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,create,async()=>{
  assert.equal(definitivePaymentRefusal(409,{error:"Refused",code:valid.code}),undefined);throw Error("ambiguous");
 }),/ambiguous/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
 await assert.rejects(executePaymentAttempt(invoice,otherActor,p,durable,legacy,create,async()=>{throw Error("unexpected request");}),/another or unverified session/);
 await assert.rejects(executePaymentAttempt(invoice,actor,p,durable,legacy,create,async()=>{throw Error("scope changed");}),/scope changed/);
 durable.removeItem=()=>{};
 const refused=await executePaymentAttempt(invoice,actor,p,durable,legacy,create,async()=>definitivePaymentRefusal(409,valid));
 assert.equal(refused.receiptId,null);assert.match(refused.warning,/not recorded.*saved retry could not be cleared/i);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
});
test("mounted invoice payment refusal checks response type and current scope before returning to journal",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx",import.meta.url),"utf8");
 assert.match(page,/if \(!\(e instanceof ApiError\)\) throw e;\s*const refusal=definitivePaymentRefusal\(e.status,e.data\);\s*if\(!refusal\)throw e;[\s\S]*?checkedWorkspaceAuthorization\(AuthStorage.getAuthHeader\(\),i.companyId,actorId\);\s*return refusal;/);
});

test("exact recorded-then-reversed outcome clears the matching pending retry, not a no-write",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","reversed-key"),create=async()=>p;
 const valid={error:"Recorded then reversed",code:"RECEIPT_REVERSED",paymentOutcome:"recorded_then_reversed"};
 assert.deepEqual(definitivePaymentRefusal(409,valid),{kind:"recorded_then_reversed"});
 for(const body of [{error:"Reversed",code:"RECEIPT_REVERSED"},{...valid,paymentOutcome:"not_recorded"},{...valid,code:"PAYMENT_IDEMPOTENCY_CONFLICT"}])assert.equal(definitivePaymentRefusal(409,body),undefined);
 await assert.rejects(executePaymentAttempt(invoice,actor,null,durable,legacy,create,async()=>{throw Error("lost reply");}),/lost reply/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
 await assert.rejects(executePaymentAttempt(invoice,actor,p,durable,legacy,create,async()=>{throw Error("ambiguous reversal");}),/ambiguous reversal/);
 await assert.rejects(executePaymentAttempt(invoice,otherActor,p,durable,legacy,create,async()=>definitivePaymentRefusal(409,valid)),/another or unverified session/);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
 const result=await executePaymentAttempt(invoice,actor,p,durable,legacy,async()=>{throw Error("must not create new key");},async sent=>{assert.deepEqual(sent,p);return definitivePaymentRefusal(409,valid);});
 assert.equal(result.receiptId,null);assert.match(result.warning,/previously recorded receipt was reversed/i);assert.doesNotMatch(result.warning,/not recorded/);
 assert.equal(readPaymentJournal(invoice,actor,durable,legacy),null);
 const retry=makePayment(invoice,"10","cash","fresh-after-reversal");
 assert.deepEqual(await executePaymentAttempt(invoice,actor,null,durable,legacy,async()=>retry,async()=>q),{receiptId:q,warning:null});
});
test("recorded-then-reversed terminal preserves saved retry if cleanup fails",async()=>{
 const durable=memoryStore(),legacy=memoryStore(),p=makePayment(invoice,"10","cash","reversed-key");
 persistPaymentJournal(invoice,actor,p,durable,legacy);durable.removeItem=()=>{};
 const result=await executePaymentAttempt(invoice,actor,p,durable,legacy,async()=>p,async()=>({kind:"recorded_then_reversed"}));
 assert.equal(result.receiptId,null);assert.match(result.warning,/previously recorded receipt was reversed.*saved retry could not be cleared/i);
 assert.deepEqual(readPaymentJournal(invoice,actor,durable,legacy),p);
});

test('linked quote opens only a unique exact same-company invoice already on the verified page', async()=>{
 const {linkedExistingInvoice}=await import('../../client/src/lib/business-invoice-form.ts');
 const company='10000000-0000-4000-8000-000000000001',quote='10000000-0000-4000-8000-000000000002';
 const id='10000000-0000-4000-8000-000000000003',other='10000000-0000-4000-8000-000000000004';
 const row={id,quoteId:quote,companyId:company};
 assert.equal(linkedExistingInvoice(quote,[row,{...row,id:other,quoteId:other}],company),row);
 assert.equal(linkedExistingInvoice(quote,[],company),null);
 assert.equal(linkedExistingInvoice(quote,[{...row,quoteId:other}],company),null);
 assert.equal(linkedExistingInvoice(quote,[{...row,companyId:other}],company),null);
 assert.equal(linkedExistingInvoice(quote,[row,{...row,id:other}],company),null);
 assert.equal(linkedExistingInvoice(quote,[row,{...row,id:other,companyId:other}],company),null);
 assert.equal(linkedExistingInvoice(quote,[{...row,id:'missing-reference'}],company),null);
 assert.equal(linkedExistingInvoice('',[row],company),null);
});

test('linked existing invoice control selects its exact loaded reference without submitting',()=>{
 const page=readFileSync(new URL('../../client/src/pages/BusinessInvoicesPage.tsx',import.meta.url),'utf8');
 assert.match(page,/const linkedInvoice=invoices\.isSuccess&&invoices\.isFetchedAfterMount&&!invoices\.isFetching\s*\?linkedExistingInvoice\(quoteId,invoices\.data,companyId\):null/);
 assert.match(page,/<Button type="button" variant="outline" disabled=\{busy\} onClick=\{\(\)=>\{if\(!busy\)setSelected\(linkedInvoice\.id\);\}\}>Open existing invoice<\/Button>/);
 assert.match(page,/\}:ready&&!quotes\.isFetching&&!jobs\.isFetching&&!invoices\.isFetching&&quoteId|<\/div>:ready&&!quotes\.isFetching&&!jobs\.isFetching&&!invoices\.isFetching&&quoteId/);
});

test('older exact linked quote and job support read-only review outside 100 recent records',async()=>{
 const {checkedLinkedQuoteForReview,exactLinkedInvoiceReview}=await import('../../client/src/lib/business-invoice-form.ts');
 const quote={id:q,companyId:co,clientId:customer,propertyId:null,status:'approved',workOrderId:job,currency:'AUD',subtotalCents:10000,taxCents:1000,totalCents:11000};
 const work={id:job,companyId:co,clientId:customer,propertyId:null,status:'completed',currency:'AUD',totalCents:11000};
 const recent=Array.from({length:100},(_,i)=>({...quote,id:`20000000-0000-4000-8000-${String(i).padStart(12,'0')}`}));
 assert.equal(invoiceCandidates(recent,[work],[],co).some(row=>row.id===q),false);
 assert.equal(checkedLinkedQuoteForReview(quote,q,co),quote);
 assert.deepEqual(exactLinkedInvoiceReview(quote,work,q,co),{quoteId:q,jobId:job,matchingCompletedWork:true});
 for(const invalid of [null,{...work,id:id},{...work,companyId:id},{...work,clientId:id},{...work,propertyId:id}])assert.deepEqual(exactLinkedInvoiceReview(quote,invalid,q,co),{quoteId:q,jobId:null,matchingCompletedWork:false});
 for(const invalid of [{...quote,id:id},{...quote,companyId:id},{...quote,clientId:'missing'},{...quote,workOrderId:'missing'}])assert.throws(()=>checkedLinkedQuoteForReview(invalid,q,co),/unavailable/);
 for(const bad of [{...work,status:'scheduled'},{...work,totalCents:1},{...work,currency:'USD'}])assert.equal(exactLinkedInvoiceReview(quote,bad,q,co).matchingCompletedWork,false);
 assert.equal(exactLinkedInvoiceReview({...quote,status:'sent'},work,q,co).matchingCompletedWork,false);
});
test('older linked review uses only existing exact reads and never enters the invoice candidate or mutation list',()=>{
 const page=readFileSync(new URL('../../client/src/pages/BusinessInvoicesPage.tsx',import.meta.url),'utf8');
 assert.match(page,/quoteId===linkedQuoteReference&&ready/);
 assert.match(page,/linkedReviewActive&&linkedReview\.isSuccess&&linkedReview\.isFetchedAfterMount&&!linkedReview\.isFetching/);
 const readOnly=page.slice(page.indexOf('const linkedReview=useQuery'),page.indexOf('const linkedReviewData='));
 assert.match(readOnly,/read<\{data:unknown\}>\(quoteDetailPath\(linkedQuoteReference\),scope\)/);
 assert.match(readOnly,/verifiedJobDetail\(\(await read<\{data:unknown\}>\(jobDetailPath\(q.workOrderId\),scope\)/);
 assert.doesNotMatch(readOnly,/apiRequest\("POST"|create\.mutate|setQuoteId/);
 assert.match(page,/if\(scopeLost\|\|busy\|\|quotes\.isFetching\|\|jobs\.isFetching\|\|!quote\)throw/);
 assert.match(page,/No invoice can be created from this review\.|no invoice can be created from this read-only review\./i);
});
