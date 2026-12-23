/** Native cockpit reads only current owner/admin membership and bounded canonical
 * run/approval fields in a single tenant transaction. No model, provider, raw
 * approval params/context, arbitrary run reason or direct approve-and-run action. */
import {withTenant,type TenantPool} from '../../infrastructure/database/tenant-context.ts';
import {buildWorkforceActivity,type WorkforceRunInput,type WorkforceApprovalInput} from '../../workforce/runtime/activity-feed.ts';
import {buildReviewInbox,type InboxRun,type InboxApproval} from '../../workforce/runtime/review-inbox.ts';

export const COCKPIT_SOURCE_LIMIT=100;
type RunRow={id:string;companyId:string;status:string;createdAt:Date;updatedAt:Date;role:string|null};
type ApprovalRow={id:string;companyId:string;status:string;action:string;createdAt:Date;expiresAt:Date};
const safeLabel=(value:unknown,fallback:string)=>typeof value==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(value)?value:fallback;

export function createNativeCockpitReader(pool:TenantPool,now:()=>Date=()=>new Date()){
 return async (companyId:string,actorId:string)=>{
  return withTenant(pool,companyId,async db=>{
   const membership=await db.query<{role:string}>('SELECT public.business_actor_role($1::uuid,$2) AS role',[companyId,actorId]);
   if(membership.rows.length!==1||!['owner','admin'].includes(membership.rows[0].role))return null;
   const current=now();
   // Field projection, not full run/approval documents. Both canonical tables
   // have company predicates as a second boundary in addition to tenant RLS.
   const runs=(await db.query<RunRow>(`SELECT id::text,company_id::text AS "companyId",status,
     created_at AS "createdAt",updated_at AS "updatedAt",team->>'coordinator' AS role
     FROM public.workforce_runs WHERE company_id=$1::uuid
     AND status IN ('completed','failed','awaiting_approval')
     ORDER BY updated_at DESC,id LIMIT $2`,[companyId,COCKPIT_SOURCE_LIMIT+1])).rows;
   const approvals=(await db.query<ApprovalRow>(`SELECT id,company_id::text AS "companyId",
     CASE WHEN status='pending' AND expires_at<=($3::timestamptz AT TIME ZONE 'UTC') THEN 'expired' ELSE status END AS status,
     action,created_at AT TIME ZONE 'UTC' AS "createdAt",expires_at AT TIME ZONE 'UTC' AS "expiresAt"
     FROM public.approvals WHERE company_id=$1::uuid AND status IN ('pending','expired')
     ORDER BY created_at DESC,id LIMIT $2`,[companyId,COCKPIT_SOURCE_LIMIT+1,current])).rows;
   const truncated=runs.length>COCKPIT_SOURCE_LIMIT||approvals.length>COCKPIT_SOURCE_LIMIT;
   const ownRuns=runs.slice(0,COCKPIT_SOURCE_LIMIT).filter(r=>r.companyId===companyId);
   const ownApprovals=approvals.slice(0,COCKPIT_SOURCE_LIMIT).filter(r=>r.companyId===companyId);
   const activityRuns:WorkforceRunInput[]=ownRuns.map(r=>({id:r.id,companyId:r.companyId,status:r.status,
    roleId:safeLabel(r.role,'Team'),startedAt:r.createdAt,finishedAt:r.updatedAt,outcomeText:r.status==='completed'?'Completed':r.status==='failed'?'Needs review':'Waiting for review'}));
   const activityApprovals:WorkforceApprovalInput[]=ownApprovals.map(a=>({id:a.id,companyId:a.companyId,status:a.status,
    action:safeLabel(a.action,'review request'),requestedAt:a.createdAt,expiresAt:a.expiresAt}));
   const reviewRuns:InboxRun[]=ownRuns.map(r=>({id:r.id,companyId:r.companyId,status:r.status,createdAt:r.createdAt,updatedAt:r.updatedAt}));
   const reviewApprovals:InboxApproval[]=ownApprovals.map(a=>({id:a.id,companyId:a.companyId,status:a.status,createdAt:a.createdAt}));
   // Existing builder may emit suggestedAction. This production read path only
   // renders review navigation, never an approval mutation or an auto-run.
   const activity=buildWorkforceActivity({companyId,runs:activityRuns,approvals:activityApprovals,now:current})
    .map(({suggestedAction:_unused,...item})=>item);
   const review=buildReviewInbox({companyId,approvals:reviewApprovals,runs:reviewRuns,toolCalls:[]},{now:()=>current});
   return {activity,review,truncated};
  },{appRole:'desk_app'});
 };
}
