import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recordServicePayment,listServiceInvoiceReceipts} from '../../server/modules/business/service-invoice-store.mjs';
import {PaymentHistoryRefusal} from '../../server/modules/business/invoice-lifecycle.mjs';

const companyId='11111111-1111-4111-8111-111111111111';
const invoiceId='22222222-2222-4222-8222-222222222222';
const receiptId='33333333-3333-4333-8333-333333333333';
const actor='staff-1';
const transactionTime=new Date('2026-12-20T00:00:00Z');
const invoice={id:invoiceId,companyId,status:'partial',currency:'AUD',subtotalCents:10000,
 taxCents:1000,totalCents:11000,paidCents:5000,dueAt:null,transactionTime};
const payment={amountCents:1000,currency:'AUD',method:'cash',idempotencyKey:'new-receipt',
 receivedOn:'2026-12-19',reference:'cash-1',evidenceNote:'Matched cash receipt',confirmedReceived:true};
const row={invoiceId,companyId,status:invoice.status,invoiceCurrency:invoice.currency,
 subtotalCents:invoice.subtotalCents,taxCents:invoice.taxCents,totalCents:invoice.totalCents,paidCents:invoice.paidCents,
 readAt:transactionTime,receiptId,receiptCompanyId:companyId,receiptInvoiceId:invoiceId,
 amountCents:5000,currency:'AUD',method:'cash',recordedAt:transactionTime,receivedOn:payment.receivedOn,
 reference:payment.reference,evidenceNote:payment.evidenceNote,recordedBy:actor};
function history(count){
 return Array.from({length:count},(_,i)=>({...row,
  receiptId:'44444444-4444-4444-8444-'+String(i).padStart(12,'0'),
  amountCents:i===0?5000-count+1:1}));
}
function fixture(evidence,existing=null){
 const calls=[];
 const client={query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('FOR UPDATE'))return {rows:[invoice]};
  if(sql.includes('idempotency_key=$3'))return {rows:existing?[existing]:[]};
  if(sql.includes('LEFT JOIN public.service_invoice_payments'))return {rows:evidence};
  if(sql.startsWith('INSERT INTO service_invoice_payments'))return {rows:[{id:receiptId}]};
  if(sql.startsWith('SELECT '))return {rows:[{...invoice,paidCents:6000}]};
  throw Error('Unexpected query');
 }};
 return {client,calls};
}
test('fresh receipt refuses mismatched, legacy unverified or unavailable ledger before insertion',async()=>{
 for(const evidence of [[{...row,amountCents:4000}],[{...row,receivedOn:null,reference:null,evidenceNote:null,recordedBy:null}],[]]){
  const {client,calls}=fixture(evidence);
  await assert.rejects(recordServicePayment(client,companyId,invoiceId,payment,actor),/Receipt ledger requires reconciliation/);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2].params,[companyId,invoiceId,501]);
  assert.ok(calls[0].sql.includes('FOR UPDATE'));
  assert.ok(calls.every(c=>!c.sql.startsWith('INSERT')));
 }
});
test('verified history allows normal insertion and balance verification',async()=>{
 const {client,calls}=fixture([row]);
 const result=await recordServicePayment(client,companyId,invoiceId,payment,actor);
 assert.equal(result.created,true);assert.equal(result.invoice.paidCents,6000);
 assert.equal(calls.length,5);
 assert.ok(calls[3].sql.startsWith('INSERT INTO service_invoice_payments'));
});
test('existing exact receipt replay does not insert or attempt fresh-entry reconciliation',async()=>{
 const {client,calls}=fixture([],{...payment,id:receiptId,companyId,invoiceId,recordedBy:actor});
 assert.deepEqual(await recordServicePayment(client,companyId,invoiceId,payment,actor),{created:false,paymentId:receiptId});
 assert.equal(calls.length,2);
});
test('reader and writer reject the same whitespace-only legacy evidence',async()=>{
 for(const field of ['reference','evidenceNote','recordedBy']){
  for(const value of ['\t\n','\u00a0','\u2003','\ufeff']){
   const {client,calls}=fixture([{...row,[field]:value}]);
   assert.equal((await listServiceInvoiceReceipts(client,companyId,invoiceId)).evidence,'unverified');
   await assert.rejects(recordServicePayment(client,companyId,invoiceId,payment,actor),/Receipt ledger requires reconciliation/);
   assert.ok(calls.every(c=>!c.sql.startsWith('INSERT')));
  }
 }
});
test('a new receipt cannot cross the existing complete-history verification bound',async()=>{
 const before=fixture(history(499));assert.equal((await recordServicePayment(before.client,companyId,invoiceId,payment,actor)).created,true);
 for(const n of [500,501]){
  const {client,calls}=fixture(history(n));
  const snapshot=await listServiceInvoiceReceipts(client,companyId,invoiceId);
  assert.equal(snapshot.evidence,n===500?'recorded':'unverified');
  await assert.rejects(recordServicePayment(client,companyId,invoiceId,payment,actor),error=>error instanceof PaymentHistoryRefusal&&error.reason===(n===500?'limit':'unverified'));
  assert.ok(calls.every(c=>!c.sql.startsWith('INSERT')));
 }
});

test('receipt history refusal is typed only after exact-key lookup, not on a conflicting existing receipt',async()=>{
 const invalid=fixture([{...row,reference:null}]);
 await assert.rejects(recordServicePayment(invalid.client,companyId,invoiceId,payment,actor),
  error=>error instanceof PaymentHistoryRefusal&&error.reason==='unverified');
 assert.ok(invalid.calls[0].sql.includes('FOR UPDATE'));
 assert.ok(invalid.calls[1].sql.includes('idempotency_key=$3'));
 const conflict=fixture([],{...payment,id:receiptId,companyId,invoiceId,recordedBy:actor,amountCents:2000});
 await assert.rejects(recordServicePayment(conflict.client,companyId,invoiceId,payment,actor),
  error=>!(error instanceof PaymentHistoryRefusal)&&error.message==='Payment idempotency conflict');
 assert.equal(conflict.calls.length,2);
});
