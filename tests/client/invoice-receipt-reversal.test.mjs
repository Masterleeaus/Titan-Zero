import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifiedInvoiceReceipts, invoiceExport, receiptReversalPath, canReverseReceipt, receiptReversalPayload, verifiedReceiptReversal } from "../../client/src/lib/business-invoice-form.ts";

// Receipt reversal (#1115, #684): the screen's checks before and after an owner reverses a receipt.
const co="10000000-0000-4000-8000-000000000001", id="10000000-0000-4000-8000-000000000002", q="10000000-0000-4000-8000-000000000003", job="10000000-0000-4000-8000-000000000004", customer="10000000-0000-4000-8000-000000000005";
const r1="10000000-0000-4000-8000-000000000006", r2="10000000-0000-4000-8000-000000000007", rev="10000000-0000-4000-8000-000000000008";
const invoice={id,companyId:co,quoteId:q,workOrderId:job,clientId:customer,status:"partial",currency:"AUD",subtotalCents:10000,taxCents:1000,totalCents:11000,paidCents:6000,dueAt:null,issuedAt:"2026-12-10T00:00:00.000Z",paidAt:null};
const receipt=(rid,amountCents,extra={})=>({id:rid,amountCents,currency:"AUD",method:"payid",recordedAt:"2026-12-17T00:00:00.000Z",receivedOn:"2026-12-17",reference:"bank-entry-1",evidenceNote:"Matched cleared funds",recordedBy:"staff-1",reversal:null,...extra});
const reversal={id:rev,reason:"Transfer bounced",reversedBy:"owner-1",reversedAt:"2026-12-20T00:00:00.000Z"};
const body=(i,receipts)=>({invoiceId:i.id,companyId:i.companyId,currency:i.currency,totalCents:i.totalCents,paidCents:i.paidCents,evidence:"recorded",receiptCount:receipts.length,receipts});

test("a reversed receipt stays in the history and is left out of the paid sum",()=>{
 const result=verifiedInvoiceReceipts(body(invoice,[receipt(r1,6000),receipt(r2,5000,{reversal})]),invoice);
 assert.equal(result.evidence,"recorded");
 assert.deepEqual(result.receipts[1].reversal,reversal);
 assert.equal(result.receipts[0].reversal,null);
 // Counting the reversed receipt as paid would not match the invoice.
 assert.throws(()=>verifiedInvoiceReceipts(body({...invoice,paidCents:11000,status:"paid",paidAt:"2026-12-18T00:00:00.000Z"},[receipt(r1,6000),receipt(r2,5000,{reversal})]),{...invoice,paidCents:11000,status:"paid",paidAt:"2026-12-18T00:00:00.000Z"}),/balance changed/);
 for(const bad of [{...reversal,id:"x"},{...reversal,reason:" "},{...reversal,reversedBy:""},{...reversal,reversedAt:"2026-12-16T00:00:00.000Z"},{...reversal,reversedAt:"later"}])
  assert.throws(()=>verifiedInvoiceReceipts(body(invoice,[receipt(r1,6000),receipt(r2,5000,{reversal:bad})]),invoice),/Receipt history unavailable/);
});

test("the printed copy marks a reversed receipt as not paid",()=>{
 const copy=invoiceExport(invoice,{id:customer,companyId:co,name:"Example Customer"},new Date("2026-12-23T00:00:00Z"),[receipt(r1,6000),receipt(r2,5000,{reversal})]);
 assert.match(copy,new RegExp(r2+" · reversed, not counted as paid"));
 assert.doesNotMatch(copy,new RegExp(r1+" · reversed"));
});

test("only a live receipt on an invoice that counts it can be reversed",()=>{
 assert.equal(canReverseReceipt(invoice,receipt(r1,6000)),true);
 assert.equal(canReverseReceipt(invoice,receipt(r2,5000,{reversal})),false);
 assert.equal(canReverseReceipt({...invoice,status:"void",paidCents:0},receipt(r1,6000)),false);
 assert.equal(canReverseReceipt({...invoice,status:"sent",paidCents:0},receipt(r1,6000)),false);
 assert.equal(canReverseReceipt({...invoice,paidCents:5000},receipt(r1,6000)),false);
});

test("the request needs a reason, a safe key and confirmation, and goes to one receipt's path",()=>{
 assert.equal(receiptReversalPath(id,r1),"/api/desk/business/invoices/"+id+"/payments/"+r1+"/reverse");
 assert.throws(()=>receiptReversalPath(id,"../x"));
 assert.deepEqual(receiptReversalPayload("  Bounced  ","key-1",true),{idempotencyKey:"key-1",reason:"Bounced",confirmedReversal:true});
 assert.throws(()=>receiptReversalPayload(" ","key-1",true),/Write why/);
 assert.throws(()=>receiptReversalPayload("Bounced","has space",true));
 assert.throws(()=>receiptReversalPayload("Bounced","key-1",false),/Confirm/);
});

test("the answer must name this invoice and receipt, and lower the balance by the receipt",()=>{
 const ok={created:true,reversalId:rev,paymentId:r1,invoice:{id,companyId:co,paidCents:0}};
 assert.deepEqual(verifiedReceiptReversal(ok,invoice,receipt(r1,6000)),{reversalId:rev,replayed:false});
 assert.deepEqual(verifiedReceiptReversal({...ok,created:false,invoice:{...ok.invoice,paidCents:6000}},invoice,receipt(r1,6000)),{reversalId:rev,replayed:true});
 for(const bad of [{...ok,paymentId:r2},{...ok,invoice:{...ok.invoice,companyId:id}},{...ok,invoice:{...ok.invoice,paidCents:1000}},{...ok,reversalId:"x"},null])
  assert.throws(()=>verifiedReceiptReversal(bad,invoice,receipt(r1,6000)));
});

test("the invoice screen offers reversal to owners only, with a reason and confirmation",()=>{
 const page=readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx",import.meta.url),"utf8");
 assert.match(page,/isOwner&&canReverseReceipt\(i,r\)&&<ReceiptReversal/);
 assert.match(page,/receiptReversalPayload\(reason,key,confirmed\)/);
 assert.match(page,/No money is refunded or moved/);
 assert.match(page,/invoice=\{chosen\} actorId=\{actorId\} isOwner=\{isOwner\}/);
});
