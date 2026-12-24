import {and,desc,eq,isNotNull,isNull,sql} from "drizzle-orm";
import {campaigns} from "@shared/schema";
import type {ScopedCampaignContactTx as Tx} from "../../storage";
import {inertDraftPredicate,inertDraftChildrenPredicate} from "./native-campaign-draft-write";
import {CampaignContactRefusal,validCampaignContactId,type NativeCampaignContactScope} from "./native-campaign-contacts";

export type NativeCampaignActorScope=Omit<NativeCampaignContactScope,"campaignId">;
export const MAX_CAMPAIGN_LIST_ROWS=10000;
// Explicit metadata projection. Provider identifiers, raw errors, arbitrary
// configuration, scripts and linked resources are not needed for read-only
// history or the list; they remain held until their own authority is verified.
const projection={id:campaigns.id,userId:campaigns.userId,companyId:campaigns.companyId,
  name:campaigns.name,type:campaigns.type,
  nativeMetadataDraft:sql<boolean>`COALESCE(${campaigns.config}='{"native_metadata_draft_v1":true}'::jsonb,false)`,
  canManageDraft:sql<boolean>`CASE WHEN ${inertDraftPredicate} THEN ${inertDraftChildrenPredicate} ELSE false END`,
  goal:sql<string|null>`CASE WHEN ${inertDraftPredicate} THEN ${campaigns.goal} ELSE NULL END`,
  status:sql<string>`CASE WHEN ${campaigns.status} COLLATE "C" IN ('draft','pending','scheduled','running','in-progress','in_progress','completed','failed','credit_failed','paused','stopped','cancelled','canceled') THEN ${campaigns.status} ELSE 'unknown' END`,
  totalContacts:campaigns.totalContacts,
  completedCalls:campaigns.completedCalls,successfulCalls:campaigns.successfulCalls,failedCalls:campaigns.failedCalls,
  startedAt:campaigns.startedAt,completedAt:campaigns.completedAt,createdAt:campaigns.createdAt,deletedAt:campaigns.deletedAt,
  scheduledFor:campaigns.scheduledFor,retryEnabled:campaigns.retryEnabled,currentRetryPass:campaigns.currentRetryPass,
  retryMaxAttempts:campaigns.retryMaxAttempts,retryIntervalMinutes:campaigns.retryIntervalMinutes,
  retryOnNoAnswer:campaigns.retryOnNoAnswer,retryOnBusy:campaigns.retryOnBusy,retryOnFailed:campaigns.retryOnFailed};
function owned(scope:NativeCampaignActorScope,archived:boolean){return and(eq(campaigns.companyId,scope.companyId),
  eq(campaigns.userId,scope.actorId),archived?isNotNull(campaigns.deletedAt):isNull(campaigns.deletedAt));}
export async function readNativeCampaignListInTransaction(tx:Tx,scope:NativeCampaignActorScope,archived:boolean){
  const rows=await tx.select(projection).from(campaigns).where(owned(scope,archived))
    .orderBy(desc(campaigns.createdAt),campaigns.id).limit(MAX_CAMPAIGN_LIST_ROWS+1).for("share");
  if(rows.length>MAX_CAMPAIGN_LIST_ROWS)throw new CampaignContactRefusal(413,"Campaign list exceeds the safe read limit; no partial list was returned.");
  return rows;
}
export async function readNativeCampaignDetailInTransaction(tx:Tx,scope:NativeCampaignContactScope,archived=false){
  if(!validCampaignContactId(scope.campaignId)||scope.campaignId.toLowerCase()==="responses")throw new CampaignContactRefusal(404,"Campaign not found");
  const [row]=await tx.select(projection).from(campaigns).where(and(owned(scope,archived),eq(campaigns.id,scope.campaignId))).for("share");
  if(!row)throw new CampaignContactRefusal(404,"Campaign not found");
  return row;
}
