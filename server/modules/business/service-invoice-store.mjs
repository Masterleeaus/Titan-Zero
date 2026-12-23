// Service invoice repository; call only from an authorized withTenant transaction.
// All paths lock quote/invoice before writes; never catch SQL failures inside the transaction.
import { invoiceRecord, planInvoiceAction, planPayment } from './invoice-lifecycle.mjs';
import {unchangedBusinessRow} from './business-mutation-result.mjs';
import {BusinessHttpError} from './business-http.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function ids(...values) { if(values.some(v=>typeof v!=='string'||!UUID.test(v))) throw TypeError('Invalid record identity'); }
const columns='id,company_id AS "companyId",quote_id AS "quoteId",work_order_id AS "workOrderId",client_id AS "clientId",currency,subtotal_cents AS "subtotalCents",tax_cents AS "taxCents",total_cents AS "totalCents",paid_cents AS "paidCents",status,due_at AS "dueAt",issued_at AS "issuedAt",paid_at AS "paidAt"';
async function lockInvoice(client,companyId,invoiceId) {
 const r=await client.query('SELECT '+columns+',now() AS "transactionTime" FROM service_invoices WHERE company_id=$1 AND id=$2 FOR UPDATE',[companyId,invoiceId]);
 return r.rows[0]??null;
}
// Shared eligibility read for both the approval preview and canonical creation.
// The caller must establish tenant/actor authorization and an open transaction.
// Lock ordering is unchanged: quote, existing invoice lookup, then job.
async function loadInvoicePreparation(client,companyId,quoteId) {
 ids(companyId,quoteId);
 const q=(await client.query('SELECT id,client_id,work_order_id,status,currency,subtotal_cents,tax_cents,total_cents FROM estimates WHERE company_id=$1 AND id=$2 FOR UPDATE',[companyId,quoteId])).rows[0];
 if(!q) return {status:'unavailable'};
 const existing=(await client.query('SELECT '+columns+' FROM service_invoices WHERE company_id=$1 AND quote_id=$2',[companyId,quoteId])).rows[0];
 if(existing) return {status:'existing',invoice:existing};
 if(q.status!=='approved'||!q.work_order_id) return {status:'blocked',reason:'approved_quote_required'};
 const j=(await client.query('SELECT status,client_id,currency,total_cents FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE',[companyId,q.work_order_id])).rows[0];
 if(!j||j.status!=='completed'||j.client_id!==q.client_id||j.currency!==q.currency||j.total_cents!==q.total_cents) return {status:'blocked',reason:'completed_matching_job_required'};
 // Validate the same canonical financial evidence for preview and actual creation.
 const amounts=[q.subtotal_cents,q.tax_cents,q.total_cents];
 if(!amounts.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647)||amounts[0]+amounts[1]!==amounts[2]||
   typeof q.currency!=='string'||!/^[A-Z]{3}$/.test(q.currency))throw Error('Invalid invoice preparation amounts');
 ids(q.id,q.work_order_id,q.client_id);
 // PostgreSQL uuid reads use canonical lowercase; valid caller input may not.
 if(q.id.toLowerCase()!==quoteId.toLowerCase())throw Error('Invalid record identity');
 return {status:'approval_required',quote:q};
}

// V11: no invoice creation or approval grant. The action runner must recheck
// authority and call createServiceInvoice after approval in its own transaction.
export async function inspectServiceInvoicePreparation(client,companyId,quoteId) {
 const result=await loadInvoicePreparation(client,companyId,quoteId);
 if(result.status==='existing') return Object.freeze({status:'existing',invoiceId:result.invoice.id});
 if(result.status==='blocked') return Object.freeze({status:'blocked',reason:result.reason});
 if(result.status==='approval_required'){
  const q=result.quote;
  const amounts=[q.subtotal_cents,q.tax_cents,q.total_cents];
  return Object.freeze({status:'approval_required',evidence:Object.freeze({
   quoteId:q.id,jobId:q.work_order_id,clientId:q.client_id,currency:q.currency,
   subtotalCents:amounts[0],taxCents:amounts[1],totalCents:amounts[2]
  })});
 }
 return Object.freeze({status:result.status});
}

export async function createServiceInvoice(client,companyId,quoteId,dueAt=null) {
 ids(companyId,quoteId);
 if(dueAt!==null&&(!(dueAt instanceof Date)||!Number.isFinite(dueAt.getTime()))) throw TypeError('Invalid due date');
 const result=await loadInvoicePreparation(client,companyId,quoteId);
 if(result.status==='unavailable') return null;
 if(result.status==='existing') return {created:false,invoice:result.invoice};
 if(result.status==='blocked') throw Error(result.reason==='approved_quote_required'?'Approved quote and linked job required':'Completed matching job required');
 const q=result.quote;
 const row=(await client.query('INSERT INTO service_invoices(company_id,quote_id,work_order_id,client_id,currency,subtotal_cents,tax_cents,total_cents,due_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING '+columns,[companyId,quoteId,q.work_order_id,q.client_id,q.currency,q.subtotal_cents,q.tax_cents,q.total_cents,dueAt])).rows[0];
 if(!row) throw Error('Invoice creation failed');
 return {created:true,invoice:row};
}
export async function changeServiceInvoice(client,companyId,invoiceId,action) {
 ids(companyId,invoiceId);
 const invoice=await lockInvoice(client,companyId,invoiceId);
 if(!invoice) return null;
 const plan=planInvoiceAction(companyId,invoice,action,invoice.transactionTime);
 if(!plan) {const {transactionTime,...row}=invoice;return unchangedBusinessRow(row);}
 // Set timestamps only on issuance, using the database clock at full precision.
 const row=(await client.query("UPDATE service_invoices SET status=$3,issued_at=CASE WHEN $4='issue' THEN now() ELSE issued_at END,paid_at=CASE WHEN $4='issue' AND $3='paid' THEN now() ELSE paid_at END,updated_at=now() WHERE company_id=$1 AND id=$2 RETURNING "+columns,[companyId,invoiceId,plan.status,action])).rows[0];
 if(!row) throw Error('Invoice update failed');
 return row;
}
export async function recordServicePayment(client,companyId,invoiceId,payment,actorId) {
 ids(companyId,invoiceId);
 if(typeof actorId!=='string'||!actorId.trim()||actorId.length>255||actorId.trim()!==actorId)throw TypeError('Invalid payment actor');
 const invoice=await lockInvoice(client,companyId,invoiceId);
 if(!invoice) return null;
 const existing=(await client.query('SELECT id,company_id AS "companyId",invoice_id AS "invoiceId",amount_cents AS "amountCents",currency,method,idempotency_key AS "idempotencyKey",received_on::text AS "receivedOn",payment_reference AS reference,evidence_note AS "evidenceNote",recorded_by AS "recordedBy",EXISTS(SELECT 1 FROM service_invoice_payment_reversals v WHERE v.company_id=service_invoice_payments.company_id AND v.invoice_id=service_invoice_payments.invoice_id AND v.payment_id=service_invoice_payments.id) AS reversed FROM service_invoice_payments WHERE company_id=$1 AND invoice_id=$2 AND idempotency_key=$3',[companyId,invoiceId,payment?.idempotencyKey??null])).rows[0]??null;
 // A retry of a receipt that was later reversed must not look like a live payment.
 if(existing?.reversed===true)
  throw new BusinessHttpError(409,'This receipt was reversed. Record the payment again as a new receipt.','RECEIPT_REVERSED');
 const plan=planPayment(companyId,invoice,{...payment,recordedBy:actorId},existing,invoice.transactionTime);
 if(plan.action==='existing') return {created:false,paymentId:plan.paymentId};
 // Reuse the canonical receipt-history verifier under the locked invoice.
 // This keeps read/write evidence rules identical, including JS whitespace
 // semantics, exact balances and the bounded complete-history contract.
 const history=await listServiceInvoiceReceipts(client,companyId,invoiceId);
 if(history?.evidence!=='recorded'||history.paidCents!==invoice.paidCents||
    history.totalCents!==invoice.totalCents||history.currency!==invoice.currency)
  throw Error('Receipt ledger requires reconciliation');
 // Never create a ledger which this application's complete-history reader
 // would immediately mark unverified. Existing exact retries return above.
 if(history.receiptCount>=RECEIPT_LIMIT)throw Error('Receipt history verification limit reached');
 // The database trigger is the only balance writer. Receipt and balance commit together.
 const receipt=(await client.query('INSERT INTO service_invoice_payments(company_id,invoice_id,amount_cents,currency,method,idempotency_key,recorded_at,received_on,payment_reference,evidence_note,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',[companyId,invoiceId,plan.payment.amountCents,plan.payment.currency,plan.payment.method,plan.payment.idempotencyKey,plan.payment.recordedAt,plan.payment.receivedOn,plan.payment.reference,plan.payment.evidenceNote,plan.payment.recordedBy])).rows[0];
 if(!receipt) throw Error('Payment receipt failed');
 const updated=(await client.query('SELECT '+columns+' FROM service_invoices WHERE company_id=$1 AND id=$2',[companyId,invoiceId])).rows[0];
 if(!updated||updated.paidCents!==plan.invoice.paidCents||updated.status!==plan.invoice.status) throw Error('Receipt balance mismatch');
 return {created:true,paymentId:receipt.id,invoice:updated};
}

/** Internal care facts only. Ledger and balance read in the same SQL snapshot; never infer a bank transfer. */
export async function readCustomerJobInvoiceEvidence(client,companyId,clientId,jobId) {
 ids(companyId,clientId,jobId);
 const rows=(await client.query(`SELECT i.id,i.company_id AS "companyId",i.client_id AS "clientId",
   i.work_order_id AS "workOrderId",i.status,i.currency,i.subtotal_cents AS "subtotalCents",
   i.tax_cents AS "taxCents",i.total_cents AS "totalCents",i.paid_cents AS "paidCents",
   i.issued_at AS "issuedAt",i.paid_at AS "paidAt",now() AS "assessedAt",
   (p.total::bigint-v.total)::text AS "ledgerCents",(p.count::bigint-v.count)::text AS "receiptCount",(p.invalid OR v.invalid) AS "invalidReceipt"
 FROM public.service_invoices i
 LEFT JOIN LATERAL (SELECT COALESCE(sum(x.amount_cents),0)::bigint AS total,count(*)::bigint AS count,
   COALESCE(bool_or(x.currency IS DISTINCT FROM i.currency OR x.reversed_at>now()),false) AS invalid
   FROM public.service_invoice_payment_reversals x WHERE x.company_id=i.company_id AND x.invoice_id=i.id) v ON true
 LEFT JOIN LATERAL (SELECT COALESCE(sum(r.amount_cents),0)::text AS total,count(*)::text AS count,
   COALESCE(bool_or(r.currency IS DISTINCT FROM i.currency OR r.amount_cents<=0 OR r.recorded_at IS NULL OR r.recorded_at>now()
    OR r.received_on IS NULL OR r.payment_reference IS NULL OR btrim(r.payment_reference)=''
    OR r.evidence_note IS NULL OR btrim(r.evidence_note)='' OR r.recorded_by IS NULL OR btrim(r.recorded_by)=''),false) AS invalid
   FROM public.service_invoice_payments r WHERE r.company_id=i.company_id AND r.invoice_id=i.id) p ON true
 WHERE i.company_id=$1 AND i.work_order_id=$2 ORDER BY i.id LIMIT 101`,[companyId,jobId])).rows;
 if(!Array.isArray(rows)||rows.length>100)throw Error('Customer invoice evidence unavailable');
 const seen=new Set();
 return rows.map(row=>{
  if(row.companyId!==companyId||row.clientId!==clientId||row.workOrderId!==jobId||!UUID.test(row.id)||seen.has(row.id))throw Error('Invalid customer invoice snapshot');
  seen.add(row.id);
  const unavailable=()=>Object.freeze({invoiceId:row.id,evidence:'unverified',status:null,financialFacts:null});
  try{invoiceRecord(companyId,row);}catch{return unavailable();}
  if(typeof row.ledgerCents!=='string'||!/^\d{1,10}$/.test(row.ledgerCents)||
     typeof row.receiptCount!=='string'||!/^\d{1,10}$/.test(row.receiptCount)||
     Number(row.ledgerCents)!==row.paidCents||row.invalidReceipt!==false||
     (row.paidCents>0&&Number(row.receiptCount)===0)||(row.paidCents===0&&Number(row.receiptCount)!==0))return unavailable();
  // A draft or voided invoice does not represent an amount currently owed.
  if(['draft','void'].includes(row.status))return Object.freeze({invoiceId:row.id,evidence:'not_payable',status:row.status,financialFacts:null});
  const validDate=d=>d instanceof Date&&Number.isFinite(d.getTime());
  if(!validDate(row.assessedAt)||!validDate(row.issuedAt)||row.issuedAt>row.assessedAt||
     (row.status==='paid'?(!validDate(row.paidAt)||row.paidAt<row.issuedAt||row.paidAt>row.assessedAt):row.paidAt!==null))return unavailable();
  return Object.freeze({invoiceId:row.id,evidence:'recorded',status:row.status,
    financialFacts:Object.freeze({currency:row.currency,totalCents:row.totalCents,recordedPaidCents:row.paidCents,
      balanceCents:row.totalCents-row.paidCents,recordedReceiptCount:Number(row.receiptCount)})});
 });
}

const RECEIPT_LIMIT=500;
const receiptMethods=new Set(['cash','payid','bank_transfer','card','other']);
/**
 * Recorded receipts for one invoice, read in one SQL snapshot with its balance.
 * Read only: no writer, no idempotency keys, never a transfer or settlement confirmation.
 * Returns null when the invoice is not in this company. Inconsistent evidence is
 * reported as unverified with no receipts, so nobody relies on a partial ledger.
 */
export async function listServiceInvoiceReceipts(client,companyId,invoiceId) {
 ids(companyId,invoiceId);
 const rows=(await client.query(`SELECT i.id AS "invoiceId",i.company_id AS "companyId",i.status,i.currency AS "invoiceCurrency",
   i.subtotal_cents AS "subtotalCents",i.tax_cents AS "taxCents",i.total_cents AS "totalCents",i.paid_cents AS "paidCents",
   statement_timestamp() AS "readAt",p.id AS "receiptId",p.company_id AS "receiptCompanyId",p.invoice_id AS "receiptInvoiceId",
   p.amount_cents AS "amountCents",p.currency,p.method,p.recorded_at AS "recordedAt",p.received_on::text AS "receivedOn",
   p.payment_reference AS reference,p.evidence_note AS "evidenceNote",p.recorded_by AS "recordedBy",
   v.id AS "reversalId",v.amount_cents AS "reversalAmountCents",v.currency AS "reversalCurrency",v.reason AS "reversalReason",
   v.reversed_by AS "reversedBy",v.reversed_at AS "reversedAt"
 FROM public.service_invoices i
 LEFT JOIN public.service_invoice_payments p ON p.company_id=i.company_id AND p.invoice_id=i.id
 LEFT JOIN public.service_invoice_payment_reversals v ON v.company_id=p.company_id AND v.invoice_id=p.invoice_id AND v.payment_id=p.id
 WHERE i.company_id=$1 AND i.id=$2 ORDER BY p.recorded_at,p.id LIMIT $3`,[companyId,invoiceId,RECEIPT_LIMIT+1])).rows;
 if(!Array.isArray(rows)||rows.length===0)return null;
 const head=rows[0];
 if(head.companyId!==companyId||head.invoiceId!==invoiceId)throw Error('Invalid receipt snapshot');
 const base={invoiceId,companyId,currency:head.invoiceCurrency,totalCents:head.totalCents,paidCents:head.paidCents};
 const unverified=()=>Object.freeze({...base,evidence:'unverified',receiptCount:null,receipts:null});
 if(rows.length>RECEIPT_LIMIT)return unverified();
 try{invoiceRecord(companyId,{id:invoiceId,companyId,status:head.status,currency:head.invoiceCurrency,
  subtotalCents:head.subtotalCents,taxCents:head.taxCents,totalCents:head.totalCents,paidCents:head.paidCents});}catch{return unverified();}
 const readAt=head.readAt;
 if(!(readAt instanceof Date)||!Number.isFinite(readAt.getTime()))return unverified();
 const receipts=[],seen=new Set();
 let sum=0;
 for(const r of rows){
  if(r.companyId!==companyId||r.invoiceId!==invoiceId)throw Error('Invalid receipt snapshot');
  if(r.receiptId===null){if(rows.length!==1)return unverified();continue;}
  if(typeof r.receiptId!=='string'||!UUID.test(r.receiptId)||seen.has(r.receiptId)||r.receiptCompanyId!==companyId||r.receiptInvoiceId!==invoiceId||
    !Number.isSafeInteger(r.amountCents)||r.amountCents<=0||r.currency!==head.invoiceCurrency||!receiptMethods.has(r.method)||
    typeof r.receivedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.receivedOn)||!Number.isFinite(Date.parse(r.receivedOn+'T00:00:00Z'))||
    typeof r.reference!=='string'||!r.reference.trim()||r.reference.length>128||typeof r.evidenceNote!=='string'||!r.evidenceNote.trim()||r.evidenceNote.length>1000||
    typeof r.recordedBy!=='string'||!r.recordedBy.trim()||r.recordedBy.length>255||
    !(r.recordedAt instanceof Date)||!Number.isFinite(r.recordedAt.getTime())||r.recordedAt>readAt)return unverified();
  // A reversal cancels its whole receipt; the receipt itself stays in the history.
  let reversal=null;
  if(r.reversalId!==null&&r.reversalId!==undefined){
   if(typeof r.reversalId!=='string'||!UUID.test(r.reversalId)||r.reversalAmountCents!==r.amountCents||r.reversalCurrency!==r.currency||
     typeof r.reversalReason!=='string'||!r.reversalReason.trim()||r.reversalReason.length>1000||
     typeof r.reversedBy!=='string'||!r.reversedBy.trim()||r.reversedBy.length>255||
     !(r.reversedAt instanceof Date)||!Number.isFinite(r.reversedAt.getTime())||r.reversedAt<r.recordedAt||r.reversedAt>readAt)return unverified();
   reversal=Object.freeze({id:r.reversalId,reason:r.reversalReason,reversedBy:r.reversedBy,reversedAt:r.reversedAt});
  }
  seen.add(r.receiptId);if(!reversal)sum+=r.amountCents;
  receipts.push(Object.freeze({id:r.receiptId,amountCents:r.amountCents,currency:r.currency,method:r.method,recordedAt:r.recordedAt,
    receivedOn:r.receivedOn,reference:r.reference,evidenceNote:r.evidenceNote,recordedBy:r.recordedBy,reversal}));
 }
 // The database triggers keep paid_cents equal to receipts minus reversals; refuse any snapshot where it is not.
 if(sum!==head.paidCents)return unverified();
 return Object.freeze({...base,evidence:'recorded',receiptCount:receipts.length,receipts:Object.freeze(receipts)});
}
