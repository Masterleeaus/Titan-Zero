import {and,eq,isNotNull,isNull,sql} from "drizzle-orm";
import {campaigns} from "@shared/schema";
import type {ScopedCampaignContactTx as Tx} from "../../storage";
import {CampaignContactRefusal,type NativeCampaignContactScope} from "./native-campaign-contacts";
import type {NativeCampaignActorScope} from "./native-campaign-core-read";
import {readLockedNativeCompanyCampaignPlan} from "./native-campaign-company-plan";

export const DRAFT_TYPES=["Lead Qualification","Feedback Collection","Promotional","Payment Reminder","Event Promotion","Survey"] as const;
export const NATIVE_DRAFT_MARKER={native_metadata_draft_v1:true} as const;
export type DraftMetadata={name:string;type:string;goal:string|null};
export function parseDraftMetadata(value:unknown):DraftMetadata{
  if(!value||typeof value!=="object"||Array.isArray(value))throw new CampaignContactRefusal(400,"Draft metadata is required.");
  const data=value as Record<string,unknown>;
  if(Object.keys(data).some(key=>!["name","type","goal"].includes(key)))throw new CampaignContactRefusal(400,"Only name, type and goal may be saved in an inert campaign draft.");
  const text=(v:unknown,max:number,required:boolean)=>{
    if(v===undefined||v===null){if(!required)return null;throw new CampaignContactRefusal(400,"Draft name and type are required.");}
    if(typeof v!=="string"||v.length>max||Array.from(v).some(ch=>ch.charCodeAt(0)===0))throw new CampaignContactRefusal(400,"Invalid draft metadata.");
    const result=v.trim();if(required&&!result)throw new CampaignContactRefusal(400,"Draft name and type are required.");return result||null;
  };
  const name=text(data.name,120,true),type=text(data.type,80,true),goal=text(data.goal,2000,false);
  if(!name||!type||!DRAFT_TYPES.some(t=>t===type))throw new CampaignContactRefusal(400,"Unsupported campaign draft type.");
  return {name,type,goal};
}
// Only the marker created by this bounded path, with no provider/automation
// or historical state, qualifies. No legacy draft is silently adopted.
export const inertDraftPredicate=sql<boolean>`(${campaigns.status}='draft' AND ${campaigns.config}='{"native_metadata_draft_v1":true}'::jsonb
  AND ${campaigns.agentId} IS NULL AND ${campaigns.voiceId} IS NULL AND ${campaigns.phoneNumberId} IS NULL
  AND ${campaigns.sipPhoneNumberId} IS NULL AND ${campaigns.plivoPhoneNumberId} IS NULL AND ${campaigns.flowId} IS NULL AND ${campaigns.script} IS NULL
  AND ${campaigns.scheduleEnabled} IS FALSE AND ${campaigns.scheduledFor} IS NULL AND ${campaigns.scheduleTimeStart} IS NULL AND ${campaigns.scheduleTimeEnd} IS NULL
  AND COALESCE(cardinality(${campaigns.scheduleDays}),0)=0 AND ${campaigns.retryEnabled} IS FALSE AND COALESCE(${campaigns.currentRetryPass},0)=0
  AND ${campaigns.totalContacts}=0 AND ${campaigns.completedCalls}=0 AND ${campaigns.successfulCalls}=0 AND ${campaigns.failedCalls}=0
  AND ${campaigns.startedAt} IS NULL AND ${campaigns.completedAt} IS NULL AND ${campaigns.batchJobId} IS NULL AND ${campaigns.batchJobStatus} IS NULL
  AND COALESCE(${campaigns.batchJobHistory},'[]'::jsonb)='[]'::jsonb AND ${campaigns.errorMessage} IS NULL AND ${campaigns.errorCode} IS NULL)`;
function owned(scope:NativeCampaignContactScope,archived:boolean){return and(eq(campaigns.id,scope.campaignId),eq(campaigns.companyId,scope.companyId),eq(campaigns.userId,scope.actorId),archived?isNotNull(campaigns.deletedAt):isNull(campaigns.deletedAt));}
export const inertDraftChildrenPredicate=sql<boolean>`(NOT EXISTS(SELECT 1 FROM public.contacts c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.calls c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.plivo_calls c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.twilio_openai_calls c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.sip_calls c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.campaign_jobs c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.leads c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.webhooks c WHERE c.campaign_id=${campaigns.id})
  AND NOT EXISTS(SELECT 1 FROM public.webhook_subscriptions w WHERE w.campaign_ids ? ${campaigns.id}))`;
async function lockInertDraft(tx:Tx,scope:NativeCampaignContactScope,archived:boolean){
  // Lock exact row before checking children. FK-backed inserts and our contact
  // path serialize against this lock. Unlinked legacy job/webhook rows are never
  // created by this draft path; existing ones explicitly block changes.
  const [row]=await tx.select({id:campaigns.id}).from(campaigns).where(owned(scope,archived)).for("update");
  if(!row)throw new CampaignContactRefusal(404,"Campaign not found");
  const [verified]=await tx.select({id:campaigns.id}).from(campaigns).where(and(owned(scope,archived),inertDraftPredicate,inertDraftChildrenPredicate));
  if(!verified)throw new CampaignContactRefusal(503,"Only an inert native metadata draft can be changed. Configured or historical campaigns remain held.");
}
async function lockCompanyCapacity(tx:Tx,scope:NativeCampaignActorScope){
  // The calling storage boundary has locked current actor membership. This
  // per-company row lock serializes cap-consuming creates and restores among
  // every manager, without preventing FK key-share checks from other tables.
  const company=await tx.execute(sql`SELECT id FROM public.companies WHERE id=${scope.companyId}::uuid FOR NO KEY UPDATE`);
  if(company.rows.length!==1)throw new CampaignContactRefusal(403,"Native company membership required");
  const plan=await readLockedNativeCompanyCampaignPlan(tx,scope.companyId);
  if(!plan||!Number.isSafeInteger(plan.campaignsLimit)||plan.campaignsLimit<0&&!(plan.paid&&plan.campaignsLimit===-1))throw new CampaignContactRefusal(503,"Plan configuration not available");
  const count=await tx.execute<{total:string}>(sql`SELECT count(*)::text AS total FROM public.campaigns WHERE company_id=${scope.companyId}::uuid AND deleted_at IS NULL`);
  const total=Number(count.rows[0].total);
  if(!Number.isSafeInteger(total)||total<0)throw new CampaignContactRefusal(503,"Campaign capacity could not be verified");
  // Preserve the existing paid catalogue's explicit -1/999 unlimited sentinel.
  // Free never inherits a global paid override or unlimited fallback.
  if(!(plan.paid&&[-1,999].includes(plan.campaignsLimit))&&total>=plan.campaignsLimit)
    throw new CampaignContactRefusal(403,"Company campaign limit reached. Archive an unused draft or select an eligible company plan.");
}
const returned={id:campaigns.id,companyId:campaigns.companyId,userId:campaigns.userId,name:campaigns.name,type:campaigns.type,goal:campaigns.goal,status:campaigns.status,deletedAt:campaigns.deletedAt};
export async function createNativeDraftInTransaction(tx:Tx,scope:NativeCampaignActorScope,raw:unknown){
  const metadata=parseDraftMetadata(raw);
  await lockCompanyCapacity(tx,scope);
  const [row]=await tx.insert(campaigns).values({...metadata,companyId:scope.companyId,userId:scope.actorId,status:"draft",config:NATIVE_DRAFT_MARKER,
    scheduleEnabled:false,retryEnabled:false,totalContacts:0,completedCalls:0,successfulCalls:0,failedCalls:0}).returning(returned);
  if(!row)throw new Error("Native draft insert failed");return row;
}
export async function updateNativeDraftInTransaction(tx:Tx,scope:NativeCampaignContactScope,kind:"edit"|"archive"|"restore",raw?:unknown){
  const archived=kind==="restore";await lockInertDraft(tx,scope,archived);
  if(kind==="restore")await lockCompanyCapacity(tx,scope);
  if(kind!=="edit"&&raw!==undefined&&raw!==null&&(typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).length!==0))
    throw new CampaignContactRefusal(400,"No fields may be supplied when archiving or restoring a draft.");
  const values=kind==="edit"?parseDraftMetadata(raw):kind==="archive"?{deletedAt:new Date()}:{deletedAt:null};
  const [row]=await tx.update(campaigns).set(values).where(and(owned(scope,archived),inertDraftPredicate,inertDraftChildrenPredicate)).returning(returned);
  if(!row)throw new CampaignContactRefusal(409,"Draft changed. Reopen it before trying again.");return row;
}
