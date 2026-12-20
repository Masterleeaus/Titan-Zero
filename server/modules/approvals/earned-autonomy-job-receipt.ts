/** #722/#920: read the actual canonical Job Completion internal staff-task effect.
 * A completed canonical durable run and created review task are NOT proof that a job was correctly completed or an
 * invoice sent. A separate trusted workforce binding must establish supervised
 * producer identity and policy compliance; an independent verifier must decide
 * correctness later. Never infer those properties from actor_user_id.
 */
import type {TenantQueryClient} from '../../infrastructure/database/tenant-context.ts';
import type {AutonomyScope} from './earned-autonomy.ts';
import {hashAction} from './approval-signing.ts';
import {sameTrustScope,validTrustId,type CanonicalOutcomeReceipt} from './earned-autonomy-intake.ts';
const REF=/^(visit_completed_review|job_missing_invoice_review):([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
type EffectRow={company_id:string;effect:string;record_id:string;staff_task_id:string;actor_user_id:string;run_key:string;created_at:string|Date};
export interface JobReviewRuntimeBinding {
 scope:AutonomyScope;epochId:string;producerId:string;runKey:string;receiptId:string;supervised:boolean;
 policyCompliant:boolean;corrected:boolean;reversed:boolean;
}
export type JobReviewRuntimeResolver=(db:TenantQueryClient,scope:AutonomyScope,receiptId:string,runKey:string)=>Promise<JobReviewRuntimeBinding|null>;
export function createJobReviewReceiptResolver(bind:JobReviewRuntimeResolver){
 return async function resolve(db:TenantQueryClient,scope:AutonomyScope,ref:string):Promise<CanonicalOutcomeReceipt|null>{
  const match=REF.exec(ref);
  if(!match||scope.domain!=='jobs'||scope.action!=='jobs.completion_review')return null;
  const effect=match[1].toLowerCase(),recordId=match[2].toLowerCase();
  const rows=(await db.query<EffectRow>(`SELECT r.company_id,r.effect,r.record_id,r.staff_task_id,r.actor_user_id,r.run_key,r.created_at
   FROM public.smart_task_record_effect_receipts r JOIN public.staff_tasks t ON t.company_id=r.company_id AND t.id=r.staff_task_id
   JOIN public.smart_task_run_claims c ON c.company_id=r.company_id AND c.run_key=r.run_key
    AND c.task_id='job-completion' AND c.phase='completed'
   WHERE r.company_id=$1::uuid AND r.effect=$2 AND r.record_id=$3::uuid AND t.kind='staff'
   AND ((r.effect='visit_completed_review' AND t.title='Completed visit to review' AND EXISTS
     (SELECT 1 FROM public.visits v WHERE v.company_id=r.company_id AND v.id=r.record_id AND v.status='completed'))
    OR (r.effect='job_missing_invoice_review' AND t.title='Completed job missing invoice' AND EXISTS
     (SELECT 1 FROM public.work_orders j WHERE j.company_id=r.company_id AND j.id=r.record_id AND j.status='completed')))`,
   [scope.companyId,effect,recordId])).rows;
  if(rows.length!==1)return null;
  const r=rows[0];
  if(r.company_id!==scope.companyId||r.effect!==effect||r.record_id!==recordId||!validTrustId(r.staff_task_id)||!validTrustId(r.actor_user_id)||!/^[0-9a-f]{64}$/.test(r.run_key))return null;
  const receiptId=hashAction('autonomy.job-review.receipt.v1',{companyId:r.company_id,effect,recordId});
  const b=await bind(db,scope,receiptId,r.run_key);
  if(!b||!sameTrustScope(scope,b.scope)||b.receiptId!==receiptId||b.runKey!==r.run_key||!validTrustId(b.producerId)||!validTrustId(b.epochId)||b.supervised!==true)return null;
  const observed=new Date(r.created_at);
  if(!Number.isFinite(observed.getTime()))return null;
  return {scope:{...scope},effect:'non_transfer',epochId:b.epochId,outputId:receiptId,outputVersion:r.run_key,producerId:b.producerId,
   receiptId,observedAt:observed.toISOString(),actualEffect:true,final:true,supervised:true,policyCompliant:b.policyCompliant,
   corrected:b.corrected,reversed:b.reversed,sourceDigest:hashAction('autonomy.job-review.effect.v1',{receiptId,runKey:r.run_key,staffTaskId:r.staff_task_id,observedAt:observed.toISOString()})};
 };
}
