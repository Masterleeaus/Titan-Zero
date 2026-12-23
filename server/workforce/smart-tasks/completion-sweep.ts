/** Default-off bounded recovery using the existing workforce scheduler (#722).
 * Operator allowlist is independent of manual activation. All domain reads are tenant-pinned.
 * No new timer, no invoice mutation, no model, no external delivery. */
import {withTenant,type TenantPool} from '../../infrastructure/database/tenant-context.ts';
import type {JobSpec} from '../runtime/scheduler.ts';
import {dispatchTenantJobCompletionReview} from './job-completion-runner.ts';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const COMPLETION_SWEEP_JOB_ID='smart-task-completion-sweep';
export const COMPLETION_SWEEP_JOB_LIMIT=20;
export const COMPLETION_SWEEP_COMPANY_LIMIT=4;
function validCompanies(value:unknown):value is string[]{
  if(!Array.isArray(value)||value.length>1000)return false;
  for(let i=0;i<value.length;i++){
    const id:unknown=value[i];
    if(typeof id!=='string'||!UUID.test(id)||(i>0&&id<=value[i-1]))return false;
  }
  return true;
}
export function completionRollout(env:Record<string,string|undefined>=process.env):string[]{
  if(env.SMART_TASK_COMPLETION_ENABLED!=='true')return [];
  const raw=env.SMART_TASK_COMPLETION_COMPANY_IDS;
  if(!raw||raw.length>37000)return [];
  const ids=raw.split(',').map(s=>s.trim());
  if(ids.length>1000||!ids.every(id=>UUID.test(id))||new Set(ids).size!==ids.length)return [];
  return ids.sort();
}
export function scheduleCompletionSweep(options:{schedule(spec:JobSpec):void;pool:TenantPool;now():number;
  companies():string[];report(counts:{visited:number;dispatched:number;failed:number}):void}){
  let lastCompany:string|null=null;
  const after=new Map<string,string>();
  // Recheck the complete live rollout before every tenant and dispatch. A malformed or
  // unavailable operator configuration must not turn into permission.
  function companies():string[]{
    try{const ids=options.companies();return validCompanies(ids)?[...ids]:[];}catch{return [];}
  }
  const allowed=(companyId:string)=>companies().includes(companyId);
  async function tick(){
    const counts={visited:0,dispatched:0,failed:0};
    const ids=companies();
    for(const key of after.keys())if(!ids.includes(key))after.delete(key);
    if(!ids.length){lastCompany=null;return;}
    // Keep the original maximum of twenty job candidates across the entire tick.
    // Rotate at most four distinct tenants, redistributing unused capacity without
    // letting a busy first tenant consume the later tenants' reserved shares.
    const first=ids.findIndex(id=>lastCompany===null||id>lastCompany);
    const offset=first<0?0:first;
    const selected=Array.from({length:Math.min(COMPLETION_SWEEP_COMPANY_LIMIT,ids.length)},(_,k)=>ids[(offset+k)%ids.length]);
    let candidates=0;
    try{
      for(let k=0;k<selected.length;k++){
        const companyId=selected[k];
        if(!allowed(companyId))continue;
        const limit=Math.floor((COMPLETION_SWEEP_JOB_LIMIT-candidates)/(selected.length-k));
        if(limit<1)break;
        lastCompany=companyId;
        try{
          const page=await withTenant(options.pool,companyId,async db=>{
            const heads=await db.query<{owner_user_id:string}>("SELECT h.owner_user_id FROM public.smart_task_heads h JOIN public.smart_task_definitions d ON d.company_id=h.company_id AND d.task_id=h.task_id AND d.version=h.current_version WHERE h.company_id=$1 AND h.task_id='job-completion' AND h.state='active' AND d.definition->'trigger' = '{\"type\":\"schedule\",\"every\":\"15m\"}'::jsonb",[companyId]);
            if(heads.rows.length!==1)return null;
            const actorUserId=heads.rows[0].owner_user_id;
            const role=await db.query<{role:string}>('SELECT public.business_actor_role($1,$2) AS role',[companyId,actorUserId]);
            if(role.rows.length!==1||!['owner','admin'].includes(role.rows[0].role))return null;
            const jobs=await db.query<{id:string}>(`SELECT j.id FROM public.work_orders j
              WHERE j.company_id=$1 AND j.status='completed' AND j.completed_at<=now()
              AND ($2::uuid IS NULL OR j.id>$2::uuid)
              AND (EXISTS (SELECT 1 FROM public.visits v WHERE v.company_id=j.company_id AND v.work_order_id=j.id AND v.status='completed'
                AND NOT EXISTS (SELECT 1 FROM public.smart_task_record_effect_receipts r WHERE r.company_id=v.company_id AND r.effect='visit_completed_review' AND r.record_id=v.id))
              OR (j.completed_at<=now()-interval '60 minutes' AND NOT EXISTS (SELECT 1 FROM public.service_invoices i WHERE i.company_id=j.company_id AND i.work_order_id=j.id)
                AND NOT EXISTS (SELECT 1 FROM public.smart_task_record_effect_receipts r WHERE r.company_id=j.company_id AND r.effect='job_missing_invoice_review' AND r.record_id=j.id)))
              ORDER BY j.id LIMIT $3`,[companyId,after.get(companyId)??null,limit]);
            return {actorUserId,jobs:jobs.rows};
          },{appRole:'desk_app'});
          if(!page){after.delete(companyId);continue;}
          if(page.jobs.length>limit)throw Error('completion_sweep_invalid_page');
          // Charge the whole page even when authorization is revoked before dispatch.
          candidates+=page.jobs.length;
          let complete=true;
          for(const job of page.jobs){
            if(!allowed(companyId)){complete=false;break;}
            if(typeof job.id!=='string'||!UUID.test(job.id))throw Error('completion_sweep_invalid_id');
            counts.visited++;
            try{
              const result=await dispatchTenantJobCompletionReview(options.pool,{companyId,actorUserId:page.actorUserId,jobId:job.id},async()=>allowed(companyId),options.now);
              if(result?.run.outcome==='completed')counts.dispatched++;
            }catch{counts.failed++;}
            after.set(companyId,job.id);
          }
          if(complete&&page.jobs.length<limit)after.delete(companyId);
        }catch{counts.failed++;}
      }
    }finally{options.report(counts);}
  }
  options.schedule({id:COMPLETION_SWEEP_JOB_ID,companyId:'workforce-system',agentId:'smart-tasks',kind:'recurring',intervalMs:15*60_000,runAt:options.now(),workKind:'scheduled',work:tick});
}
