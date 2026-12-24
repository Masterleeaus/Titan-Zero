import type { AuthRequest } from "../middleware/auth";
import { getCompanyScope } from "../middleware/company-scope";
import { CampaignContactRefusal, validCampaignContactId } from "../modules/campaigns/native-campaign-contacts";

/** Native bearer identity only, never the optional legacy parent-user context. */
export function nativeCampaignActorScope(req:AuthRequest) {
  const context=req as AuthRequest&{isTeamMember?:unknown;teamMember?:unknown;adminTeamMember?:unknown};
  if(context.isTeamMember||context.teamMember||context.adminTeamMember||typeof req.userId!=="string"||req.user?.id!==req.userId)
    throw new CampaignContactRefusal(403,"Native company membership required");
  return {companyId:getCompanyScope(req),actorId:req.userId};
}
export function nativeCampaignHistoryScope(req:AuthRequest,campaignId:unknown) {
  const scope=nativeCampaignActorScope(req);
  if(!validCampaignContactId(campaignId))throw new CampaignContactRefusal(404,"Campaign not found");
  return {...scope,campaignId};
}
