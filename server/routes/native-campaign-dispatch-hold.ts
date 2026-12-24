import type {Response} from "express";
import type {AuthRequest} from "../middleware/auth";
import {readNativeCampaignDetail} from "../storage";
import {nativeCampaignHistoryScope} from "./native-campaign-history-scope";
import {nativeCampaignCoreFailure} from "./native-campaign-core-guard";

type HeldAction="validate"|"execute"|"cancel"|"retry"|"stop"|"pause"|"resume"|"test-call"|"batch/cancel"|"batch/retry";
const STOP_ACTIONS=new Set<HeldAction>(["cancel","stop","pause","batch/cancel"]);
/** Terminal guard. A local status flip cannot prove a provider stopped; no
 * provider or webhook call, legacy handler or mutation is issued here. */
export function holdNativeCampaignProviderAction(action:HeldAction){
  return async(req:AuthRequest,res:Response)=>{
    res.setHeader("Cache-Control","private, no-store");
    try{
      await readNativeCampaignDetail(nativeCampaignHistoryScope(req,req.params.id??req.params.campaignId));
      const error=STOP_ACTIONS.has(action)
        ?"Campaign stop, cancel and pause controls are temporarily unavailable. No provider stop request was sent. If the campaign may be running, verify its actual provider status immediately before relying on this screen."
        :"Campaign activation and provider actions are temporarily unavailable until scoped access and operational safety are verified. No provider action was sent.";
      return res.status(503).json({error,code:"CAMPAIGN_PROVIDER_ACTION_HELD",action,externalActionTaken:false,...(action==="validate"?{valid:false,canStart:false}:{})});
    }catch(error){return nativeCampaignCoreFailure(error,res);}
  };
}
