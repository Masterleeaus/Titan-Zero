// Reverse one recorded receipt (#1115, #684). Call only from an authorized withTenant transaction.
// Append-only: the receipt stays in the history and a reversal row is added. The database trigger is
// the only writer that lowers the balance. No refund, payout or other money movement happens here.
import {BusinessHttpError} from './business-http.mjs';
import {listServiceInvoiceReceipts} from './service-invoice-store.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY=/^[A-Za-z0-9_-]{1,128}$/;
const invoiceColumns='id,company_id AS "companyId",currency,total_cents AS "totalCents",paid_cents AS "paidCents",status,due_at AS "dueAt",paid_at AS "paidAt"';
const reversible=new Set(['partial','paid','overdue']);

/** Plain reason text: 1 to 1000 characters after trimming, no control characters. */
export function reversalReason(value){
 if(typeof value!=='string')return null;
 const text=value.trim();
 if(text.length<1||text.length>1000)return null;
 for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);if(c<32||c===127)return null;}
 return text;
}

/** Validates the request before any lock; a TypeError becomes a plain 400 at the HTTP boundary. */
export function reversalRequest(companyId,invoiceId,paymentId,input,actorId){
 if(![companyId,invoiceId,paymentId].every(v=>typeof v==='string'&&UUID.test(v)))throw TypeError('Invalid record identity');
 if(typeof actorId!=='string'||!actorId.trim()||actorId.length>255||actorId.trim()!==actorId)throw TypeError('Invalid reversal actor');
 const reason=reversalReason(input?.reason);
 if(!input||input.confirmedReversal!==true||typeof input.idempotencyKey!=='string'||!KEY.test(input.idempotencyKey)||!reason)throw TypeError('Invalid reversal');
 return Object.freeze({idempotencyKey:input.idempotencyKey,reason,actorId});
}

export async function reverseServicePayment(client,companyId,invoiceId,paymentId,input,actorId){
 const request=reversalRequest(companyId,invoiceId,paymentId,input,actorId);
 const invoice=(await client.query('SELECT '+invoiceColumns+' FROM service_invoices WHERE company_id=$1 AND id=$2 FOR UPDATE',[companyId,invoiceId])).rows[0];
 if(!invoice)return null;
 // Same key: an exact retry returns the saved reversal; anything different is a conflict.
 const saved=(await client.query('SELECT id,payment_id AS "paymentId",reason,reversed_by AS "reversedBy" FROM service_invoice_payment_reversals WHERE company_id=$1 AND invoice_id=$2 AND idempotency_key=$3',
  [companyId,invoiceId,request.idempotencyKey])).rows[0];
 if(saved){
  if(saved.paymentId!==paymentId.toLowerCase()||saved.reason!==request.reason||saved.reversedBy!==request.actorId)
   throw new BusinessHttpError(409,'This request key was already used for a different reversal. Reload the invoice and try again.','REVERSAL_KEY_CONFLICT');
  return {created:false,reversalId:saved.id,paymentId:saved.paymentId,invoice};
 }
 // Reuse the canonical receipt-history verifier under the locked invoice, as payment recording does.
 const history=await listServiceInvoiceReceipts(client,companyId,invoiceId);
 if(history?.evidence!=='recorded'||history.paidCents!==invoice.paidCents||history.currency!==invoice.currency)
  throw Error('Receipt ledger requires reconciliation');
 const receipt=history.receipts.find(r=>r.id===paymentId.toLowerCase());
 if(!receipt)throw new BusinessHttpError(404,'Receipt not found on this invoice.');
 if(receipt.reversal)throw new BusinessHttpError(409,'This receipt has already been reversed.','RECEIPT_ALREADY_REVERSED');
 if(!reversible.has(invoice.status)||invoice.paidCents<receipt.amountCents)
  throw new BusinessHttpError(409,'This invoice cannot have receipts reversed in its current state.','RECEIPT_NOT_REVERSIBLE');
 const row=(await client.query('INSERT INTO service_invoice_payment_reversals(company_id,invoice_id,payment_id,amount_cents,currency,reason,reversed_by,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
  [companyId,invoiceId,receipt.id,receipt.amountCents,receipt.currency,request.reason,request.actorId,request.idempotencyKey])).rows[0];
 if(!row)throw Error('Receipt reversal failed');
 const updated=(await client.query('SELECT '+invoiceColumns+' FROM service_invoices WHERE company_id=$1 AND id=$2',[companyId,invoiceId])).rows[0];
 if(!updated||updated.paidCents!==invoice.paidCents-receipt.amountCents||updated.paidAt!==null)throw Error('Reversal balance mismatch');
 return {created:true,reversalId:row.id,paymentId:receipt.id,invoice:updated};
}
