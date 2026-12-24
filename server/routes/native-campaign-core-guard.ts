import type {Response} from "express";
import type {AuthRequest} from "../middleware/auth";
import {assertLegacyContactsManager,LegacyContactsAccessDenied,readNativeCampaignDetail,createNativeCampaignDraft,changeNativeCampaignDraft} from "../storage";
import {CampaignContactRefusal} from "../modules/campaigns/native-campaign-contacts";
import {CompanyScopeError} from "../middleware/company-scope";
import {nativeCampaignActorScope,nativeCampaignHistoryScope} from "./native-campaign-history-scope";
import {logger} from "../utils/logger";

export function nativeCampaignCoreFailure(error:unknown,res:Response){
  if(error instanceof LegacyContactsAccessDenied||error instanceof CompanyScopeError)return res.status(403).json({error:"Native company membership required"});
  if(error instanceof CampaignContactRefusal)return res.status(error.status).json({error:error.message});
  logger.error("Native campaign metadata operation failed",error);
  return res.status(500).json({error:"Could not verify campaign access"});
}
// The old write/provider handlers deliberately remain behind this no-next
// barrier until their own company, resource and entitlement transactions are
// independently verified. Do not revive a legacy fallback on failure.
export function holdNativeCampaignOperation(kind:"create"|"edit"|"archive"|"restore"|"batch"){
  return async (req:AuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","private, no-store");
    try{
      if(kind==="create"){
        const scope=nativeCampaignActorScope(req);await assertLegacyContactsManager(scope.actorId,scope.companyId);
      }else await readNativeCampaignDetail(nativeCampaignHistoryScope(req,req.params.id??req.params.campaignId),kind==="restore");
      return res.status(503).json({error:kind==="batch"?"Provider batch details are temporarily unavailable until scoped access is verified.":"Campaign changes are temporarily unavailable until scoped write access is verified."});
    }catch(error){return nativeCampaignCoreFailure(error,res);}
  };
}

/** Terminal native draft-only operation. No legacy handler or provider fallthrough. */
export function nativeDraftOperation(kind:"create"|"edit"|"archive"|"restore"){
  return async (req:AuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","private, no-store");
    try{
      if(kind==="create")return res.status(201).json(await createNativeCampaignDraft(nativeCampaignActorScope(req),req.body));
      const result=await changeNativeCampaignDraft(nativeCampaignHistoryScope(req,req.params.id),kind,req.body);
      return res.json(kind==="archive"?{success:true}:result);
    }catch(error){return nativeCampaignCoreFailure(error,res);}
  };
}
