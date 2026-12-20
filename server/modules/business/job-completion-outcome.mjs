// #722: one native, tenant-pinned completion review; no invoice or customer-send authority.
import {createHash} from 'node:crypto';
import {readJobCompletionEvidence} from './job-visit-store.mjs';
import {inspectServiceInvoicePreparation} from './service-invoice-store.mjs';
import {inspectVisitCompletionNotice} from './visit-completion-notice.mjs';
import {findMissingJobInvoice} from './job-invoice-exception.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
const validId=x=>typeof x==='string'&&UUID.test(x);
export const MISSING_INVOICE_GRACE_MINUTES=60;
const VISIT='visit_completed_review', MISSING='job_missing_invoice_review';
const titles=Object.freeze({[VISIT]:'Completed visit to review',[MISSING]:'Completed job missing invoice'});
function one(rows){
 if(!Array.isArray(rows)||rows.length!==1)throw Error('Invalid record effect result');
 return rows[0];
}
function validateReceipt(row,companyId,effect,recordId){
 if(row.companyId!==companyId||row.effect!==effect||row.recordId!==recordId||!validId(row.staffTaskId))throw Error('Invalid record effect receipt');
 return row.staffTaskId;
}
async function existingReceipt(db,companyId,effect,recordId){
 const rows=(await db.query('SELECT company_id AS "companyId",effect,record_id AS "recordId",staff_task_id AS "staffTaskId" FROM public.smart_task_record_effect_receipts WHERE company_id=$1 AND effect=$2 AND record_id=$3',[companyId,effect,recordId])).rows;
 return rows.length?validateReceipt(one(rows),companyId,effect,recordId):null;
}
export async function readJobCompletionOutcome(db,companyId,jobId){
 if(![companyId,jobId].every(validId))throw TypeError('Invalid completion review identity');
 // Preserve the established quote-before-job lock order of invoice creation.
 const quotes=(await db.query("SELECT id FROM public.estimates WHERE company_id=$1 AND work_order_id=$2 AND status='approved' ORDER BY id LIMIT 2",[companyId,jobId])).rows;
 if(quotes.length>2||quotes.some(q=>!validId(q.id)))throw Error('Invalid completion quote snapshot');
 const quoteId=quotes.length===1?quotes[0].id:null;
 const prepared=quoteId?await inspectServiceInvoicePreparation(db,companyId,quoteId):null;
 const evidence=await readJobCompletionEvidence(db,companyId,jobId);
 if(!evidence)return null;
 const invoices=(await db.query('SELECT id FROM public.service_invoices WHERE company_id=$1 AND work_order_id=$2 ORDER BY id LIMIT 2',[companyId,jobId])).rows;
 if(invoices.length>2||invoices.some(i=>!validId(i.id)))throw Error('Invalid completion invoice snapshot');
 let invoice;
 if(invoices.length===1)invoice={status:'existing',invoiceId:invoices[0].id};
 else if(invoices.length>1)invoice={status:'blocked',reason:'multiple_invoices'};
 else if(quotes.length!==1)invoice={status:'blocked',reason:quotes.length?'multiple_approved_quotes':'approved_quote_required'};
 else if(prepared?.status==='approval_required'&&evidence.summaryState==='verified')invoice={status:'approval_required',quoteId,evidence:prepared.evidence};
 else invoice={status:'blocked',reason:prepared?.status==='approval_required'?'completion_evidence_unverified':prepared?.status==='blocked'?prepared.reason:'invoice_reconciliation_required'};
 const notices=[];
 for(const visitId of evidence.completedVisitIds){
  const notice=await inspectVisitCompletionNotice(db,companyId,jobId,visitId);
  if(!notice)throw Error('Completion visit changed');
  notices.push({...notice,staffTaskId:await existingReceipt(db,companyId,VISIT,visitId)});
 }
 const missing=await findMissingJobInvoice(db,companyId,jobId,MISSING_INVOICE_GRACE_MINUTES);
 const missingInvoice=missing?{...missing,staffTaskId:await existingReceipt(db,companyId,MISSING,jobId)}:null;
 // Receipt creation does not change the run identity. A new canonical completion
 // state can start a new run; semantic record receipts still prohibit duplicate effects.
 // Progress counts are advisory; retain the existing run identity and effect semantics.
 const readinessIdentity={state:evidence.readiness.state,blocker:evidence.readiness.blocker};
 const planKey=createHash('sha256').update(JSON.stringify([jobId,evidence.jobStatus,readinessIdentity,evidence.summaryState,evidence.summary,invoice,
  notices.map(({visitId,completedAt,evidencePresent})=>[visitId,completedAt,evidencePresent]),missing?.effectKey??null])).digest('hex');
 const {completedVisitIds,...safeEvidence}=evidence;
 return {...safeEvidence,invoice,notices,missingInvoice,graceMinutes:MISSING_INVOICE_GRACE_MINUTES,planKey};
}
async function recordEffect(db,companyId,actorId,runKey,effect,recordId,description){
 // Receipt and canonical staff task share the caller's transaction. No writes
 // to the job, visit, invoice, message or provider.
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[companyId+':'+effect+':'+recordId]);
 const prior=await existingReceipt(db,companyId,effect,recordId);
 if(prior)return {created:false,staffTaskId:prior};
 const row=one((await db.query("INSERT INTO public.staff_tasks(company_id,kind,title,description,priority) VALUES($1,'staff',$2,$3,'normal') RETURNING id,company_id AS \"companyId\",kind",[companyId,titles[effect],description])).rows);
 if(row.companyId!==companyId||row.kind!=='staff'||!validId(row.id))throw Error('Invalid completion staff task');
 const receipt=one((await db.query('INSERT INTO public.smart_task_record_effect_receipts(company_id,effect,record_id,staff_task_id,actor_user_id,run_key) VALUES($1,$2,$3,$4,$5,$6) RETURNING company_id AS "companyId",effect,record_id AS "recordId",staff_task_id AS "staffTaskId"',[companyId,effect,recordId,row.id,actorId,runKey])).rows);
 if(validateReceipt(receipt,companyId,effect,recordId)!==row.id)throw Error('Completion receipt mismatch');
 return {created:true,staffTaskId:row.id};
}
export async function ensureJobCompletionReviewEffects(db,companyId,actorId,jobId,planKey,runKey){
 if(![companyId,jobId].every(validId)||typeof actorId!=='string'||!actorId||actorId.length>128||typeof planKey!=='string'||!HASH.test(planKey)||typeof runKey!=='string'||!HASH.test(runKey))throw TypeError('Invalid completion effect identity');
 const auth=one((await db.query('SELECT nullif(current_setting(\'app.company_id\',true),\'\')::uuid AS "companyId", public.business_actor_role($1,$2) AS role',[companyId,actorId])).rows);
 if(auth.companyId!==companyId||!['owner','admin'].includes(auth.role))throw Error('Completion review authorization denied');
 const review=await readJobCompletionOutcome(db,companyId,jobId);
 if(!review||review.planKey!==planKey)throw Error('Completion review changed');
 let createdCount=0,existingCount=0;
 for(const n of review.notices){
  const receipt=await recordEffect(db,companyId,actorId,runKey,VISIT,n.visitId,'Job '+jobId+'; visit '+n.visitId+' recorded as completed. Evidence present: '+(n.evidencePresent?'yes':'no')+'. Review the canonical job before further action.');
  if(receipt.created)createdCount++;else existingCount++;
 }
 if(review.missingInvoice){
  const receipt=await recordEffect(db,companyId,actorId,runKey,MISSING,jobId,'Completed job '+jobId+' has no recorded invoice after '+MISSING_INVOICE_GRACE_MINUTES+' minutes. Review the approved quote and invoice eligibility. No invoice was created.');
  if(receipt.created)createdCount++;else existingCount++;
 }
 return {createdCount,existingCount};
}
