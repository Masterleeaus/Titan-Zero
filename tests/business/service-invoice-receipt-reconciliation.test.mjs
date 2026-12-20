import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recordServicePayment} from '../../server/modules/business/service-invoice-store.mjs';

const companyId='11111111-1111-4111-8111-111111111111';
const invoiceId='22222222-2222-4222-8222-222222222222';
const receiptId='33333333-3333-4333-8333-333333333333';
const actor='staff-1';
const transactionTime=new Date('2026-12-20T00:00:00Z');
const invoice={id:invoiceId,companyId,status:'partial',currency:'AUD',subtotalCents:10000,
 taxCents:1000,totalCents:11000,paidCents:5000,dueAt:null,transactionTime};
const payment={amountCents:1000,currency:'AUD',method:'cash',idempotencyKey:'new-receipt',
 receivedOn:'2026-12-19',reference:'cash-1',evidenceNote:'Matched cash receipt',confirmedReceived:true};
function fixture(evidence,existing=null){
 const calls=[];
 const client={query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('FOR UPDATE'))return {rows:[invoice]};
  if(sql.includes('idempotency_key=$3'))return {rows:existing?[existing]:[]};
  if(sql.includes('bool_or'))return {rows:evidence?[evidence]:[]};
  if(sql.startsWith('INSERT INTO service_invoice_payments'))return {rows:[{id:receiptId}]};
  if(sql.startsWith('SELECT '))return {rows:[{...invoice,paidCents:6000}]};
  throw Error('Unexpected query');
 }};
 return {client,calls};
}
test('fresh receipt refuses mismatched, legacy unverified or unavailable ledger before insertion',async()=>{
 for(const evidence of [{ledgerCents:'4000',invalidReceipt:false},{ledgerCents:'5000',invalidReceipt:true},null]){
  const {client,calls}=fixture(evidence);
  await assert.rejects(recordServicePayment(client,companyId,invoiceId,payment,actor),/Receipt ledger requires reconciliation/);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2].params,[companyId,invoiceId,'AUD']);
  assert.ok(calls[0].sql.includes('FOR UPDATE'));
  assert.ok(calls.every(c=>!c.sql.startsWith('INSERT')));
 }
});
test('verified history allows normal insertion and balance verification',async()=>{
 const {client,calls}=fixture({ledgerCents:'5000',invalidReceipt:false});
 const result=await recordServicePayment(client,companyId,invoiceId,payment,actor);
 assert.equal(result.created,true);assert.equal(result.invoice.paidCents,6000);
 assert.equal(calls.length,5);
 assert.ok(calls[3].sql.startsWith('INSERT INTO service_invoice_payments'));
});
test('existing exact receipt replay does not insert or attempt fresh-entry reconciliation',async()=>{
 const {client,calls}=fixture(null,{...payment,id:receiptId,companyId,invoiceId,recordedBy:actor});
 assert.deepEqual(await recordServicePayment(client,companyId,invoiceId,payment,actor),{created:false,paymentId:receiptId});
 assert.equal(calls.length,2);
});
