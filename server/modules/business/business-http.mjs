// Trusted HTTP boundary. Authentication middleware must populate req.user.
// Every operation and its audit receipt share the restricted transaction.
import {PaymentOverBalanceError,PaymentHistoryRefusal,PaymentAlreadyReversed} from './invoice-lifecycle.mjs';
import {isUnchangedBusinessRow} from './business-mutation-result.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId=v=>typeof v==='string'&&UUID.test(v);
const conflicts=new Set([
 'Booking requires confirmed price, time and staff reconciliation','Booking quote requires reconciliation','Booking customer requires reconciliation','Booking price or quote link requires reconciliation','Booking job handoff requires reconciliation','Quote creation key conflict','Quote must be approved','Quote already expired','Invalid quote transition',
 'Quote requires verified totals and currency','Job closed','Visit cannot be assigned',
 'Active company membership required','Invalid visit transition','Staff assignment required',
 'Invalid job transition','Scheduled visit required','Active assigned visit required',
 'Cancel outstanding visits first','Finish all visits and complete at least one',
 'Completion evidence required','Required completion criteria outstanding',
 'Approved quote and linked job required','Completed matching job required',
 'Only draft invoices can be issued','Due date precedes issue date','Invoice is not overdue',
 'Recorded payments require reconciliation before voiding','Payment idempotency conflict',
 'Invoice is not payable','Payment exceeds remaining balance',
]);
// Only known lifecycle failures get actionable public text; never reflect database text.
const lifecycleConflicts=new Map([
 ['Cancel the linked booking first',['LINKED_BOOKING_CANCEL_REQUIRED','Cancel this appointment from Bookings (/app/bookings) first. The linked visit will cancel with it.']],
 ['Receipt ledger requires reconciliation',['PAYMENT_LEDGER_UNVERIFIED','Reconcile the recorded receipts before entering another payment.']],
 ['Receipt history verification limit reached',['PAYMENT_HISTORY_LIMIT','The complete receipt history has reached its verification limit. Contact support before entering another payment.']],
 ['Verified competency required for assignment or visit start',['STAFF_COMPETENCY_REQUIRED','This staff member lacks current verified evidence for the job requirements. Choose eligible staff or review their credentials before assigning or starting work.']],
 ['Completion evidence replay conflict',['COMPLETION_EVIDENCE_CONFLICT','The visit already has different completion evidence. Reload and reconcile the recorded evidence.']],
 ['Staff already assigned to overlapping visit',['STAFF_VISIT_CONFLICT','This staff member already has an overlapping active visit. Choose another staff member or time.']],
 ['Schedule job before recording visit activity',['JOB_NOT_SCHEDULED','Schedule the job before recording visit activity.']],
 ['Start job before completing visit',['JOB_NOT_STARTED','Start the job before completing the visit.']],
 ['Invalid visit transition',['INVALID_VISIT_TRANSITION','Reload the visit and use its next permitted status.']],
 ['Staff assignment required',['STAFF_ASSIGNMENT_REQUIRED','Assign staff before recording visit activity.']],
 ['Invalid job transition',['INVALID_JOB_TRANSITION','Reload the job and use its next permitted status.']],
 ['Scheduled visit required',['SCHEDULED_VISIT_REQUIRED','Schedule a visit before scheduling the job.']],
 ['Active assigned visit required',['ACTIVE_VISIT_REQUIRED','Record arrival on an assigned visit before starting the job.']],
 ['Cancel outstanding visits first',['OUTSTANDING_VISITS','Cancel outstanding visits before cancelling the job.']],
 ['Finish all visits and complete at least one',['UNFINISHED_VISITS','Finish all visits and complete at least one.']],
 ['Completion evidence required',['COMPLETION_EVIDENCE_REQUIRED','Record completion evidence before closing the job.']],
 ['Required completion criteria outstanding',['COMPLETION_CRITERIA_OUTSTANDING','Finish the required completion criteria.']],
]);
export class BusinessHttpError extends Error {
 constructor(status,message,code=null){super(message);this.status=status;this.code=code;}
}
// Quotes and invoices are part of the paid plans (owner decision, 20 December 2026).
export const PAID_PLAN_REQUIRED='PAID_PLAN_REQUIRED';
const paidPlanMessage='Creating quotes and invoices is part of the Assistant and Agent Teams plans. Choose a plan to continue. Existing quotes, invoices and payments stay available.';
// paidPlan receives the same scoped transaction client after the role check, before any work. It must fail closed.
export function businessHandler({transact,parse,run,action=null,resource=null,shouldAudit=()=>true,requiredRole=null,paidPlan=null,log=()=>{}}){
 if(action&&!resource)throw Error('Audit resource required');
 return async(req,res)=>{
  const actor=req.user?.id, companyId=req.user?.companyId;
  if(typeof actor!=='string'||!actor||actor.length>255)return res.status(401).json({error:'Authentication required'});
  if(!validId(companyId))return res.status(403).json({error:'Company scope required'});
  try{
   const input=parse(req);
   const result=await transact(companyId,async client=>{
    const role=(await client.query('SELECT public.business_actor_role($1,$2) AS role',[companyId,actor])).rows[0]?.role;
    // requiredRole: null = owner or admin; 'owner' = owner only; 'member' = any current member (#1407).
    const denied=requiredRole==='member'?!['owner','admin','member'].includes(role):requiredRole?role!==requiredRole:role!=='owner'&&role!=='admin';
    if(denied)
     throw new BusinessHttpError(403,requiredRole==='owner'?'Business owner required':requiredRole==='member'?'Business membership required':'Business administrator required');
    if(paidPlan){
     let paid=false;
     try{paid=(await paidPlan(companyId,client))===true;}catch{paid=false;}
     if(!paid)throw new BusinessHttpError(402,paidPlanMessage,PAID_PLAN_REQUIRED);
    }
    const data=await run(client,companyId,input,actor);
    if(data==null)throw new BusinessHttpError(404,'Record not found');
    // Replay-aware routes explicitly distinguish a committed mutation from a successful no-op.
    if(action && !isUnchangedBusinessRow(data) && shouldAudit(data,input)){
     const id=resource(data,input);
     if(!validId(id))throw Error('Missing audit resource');
     await client.query('SELECT public.business_append_audit($1,$2,$3,$4)',[companyId,actor,action,id]);
    }
    return data;
   });
   return res.status(200).json({data:result});
  }catch(error){
   if(error instanceof BusinessHttpError)return res.status(error.status).json(error.code?{error:error.message,code:error.code}:{error:error.message});
   if(error instanceof TypeError||error instanceof RangeError)return res.status(400).json({error:'Invalid business request'});
   if(error instanceof PaymentOverBalanceError)return res.status(409).json({error:'Payment was not recorded because it exceeds the remaining balance.',code:'PAYMENT_EXCEEDS_BALANCE'});
   // Only the typed locked receipt refusal, on the payment-recording action,
   // can attest that this exact attempt did not record a payment. The enclosing
   // transaction has unwound. Text-matched conflicts remain ambiguous.
   if(error instanceof PaymentHistoryRefusal&&action==='business.payment.record'){
    const lifecycle=lifecycleConflicts.get(error.message);
    if(lifecycle)return res.status(409).json({error:lifecycle[1],code:lifecycle[0],paymentOutcome:'not_recorded'});
   }
   if(error instanceof PaymentAlreadyReversed&&action==='business.payment.record')return res.status(409).json({error:'The previously recorded receipt was reversed. Review the outstanding balance before recording another.',code:'RECEIPT_REVERSED',paymentOutcome:'recorded_then_reversed'});
   const lifecycle=lifecycleConflicts.get(error?.message);
   if(lifecycle)return res.status(409).json({error:lifecycle[1],code:lifecycle[0]});
   if(conflicts.has(error?.message))return res.status(409).json({error:'Business record conflict'});
   if(['23503','23505','23514','40001','40P01'].includes(error?.code))return res.status(409).json({error:'Business record conflict'});
   if(error?.code==='42501')return res.status(403).json({error:'Business action denied'});
   log({name:error?.name??'Error',code:error?.code??null});
   return res.status(500).json({error:'Business operation failed'});
  }
 };
}
