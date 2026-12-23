/** Production adapter from verified signed site commands to the ONE workforce runtime.
 * Assistant uses the priced model; the first Team duties use fixed canonical reads without tokens.
 * Unsupported proactive, write or arbitrary tool instructions remain unavailable.
 */
import { getActiveWorkforceRuntime, type WorkforceRuntime } from '../../workforce/runtime/compose.ts';
import { siteReviewRunId } from '../../workforce/runtime/site-model-identity.ts';
import { tryCompanyId } from '../../services/ai-runtime/company.ts';
import type { RosterAgent } from '../../workforce/roster.ts';
import type { PaidDispatch, PaidResult, SitePrincipal } from './paid-command.ts';
import { SITE_REVIEWS, selectSiteReview, reviewAgent, isSiteReview, decodeReviewSummary, type SiteReviewId } from './site-team-review.ts';
import { NO_USAGE } from './contract.ts';
import { canStartWork, isRunStopped } from '../../workforce/runtime/controls.ts';
import {compactText} from '../../workforce/runtime/question-trim.ts';

type ListAgents=(companyId:string,runtime:WorkforceRuntime)=>Promise<readonly RosterAgent[]>;

async function readReview(runtime:WorkforceRuntime,principal:SitePrincipal,runId:string,authorize:()=>Promise<boolean>,listAgents:ListAgents,expected?:SiteReviewId):Promise<PaidResult|null>{
 const company=tryCompanyId(principal.companyId);
 if(!company || (await authorize())!==true)return null;
 const run=await runtime.store.getRun(company,runId);
 if(!run || run.companyId!==company)return null;
 const creations=(await runtime.store.listAudit(company,runId)).filter(e=>e.kind==='run.created');
 if(creations.length!==1)return null;
 const a=creations[0];
 const requestId=a.data.siteReviewRequestId;
 const review=a.data.siteReviewId;
 if(a.companyId!==company || a.runId!==runId || a.data.siteReviewConnectionId!==principal.connectionId || a.data.siteReviewPairingRevision!==principal.pairingRevision ||
   typeof requestId!=='string' || !isSiteReview(review) || (expected!==undefined && review!==expected) ||
   typeof a.data.siteReviewAgentId!=='string' || typeof a.data.siteReviewLeadId!=='string' || a.data.modelRequestedBy!==undefined ||
   siteReviewRunId(company,{connectionId:principal.connectionId,requestId,pairingRevision:principal.pairingRevision})!==runId ||
   run.team.id!==SITE_REVIEWS[review].team || run.team.coordinator!==SITE_REVIEWS[review].role)return null;
 const summary=run.status==='completed'?decodeReviewSummary(run.reason):null;
 if(run.status==='completed' && (!summary || summary.review!==review))return null;
 // Completed counts are protected business data, even on a duplicate or status lookup.
 // Status-only receipts for noncompleted runs remain site/grant scoped; no count is returned.
 if(summary){
  const assignment=reviewAgent(company,await listAgents(company,runtime),review);
  const controls=runtime.controls;
  if(!assignment || !controls || assignment.agentId!==a.data.siteReviewAgentId || assignment.leadId!==a.data.siteReviewLeadId)return null;
  const state=controls.state();
  if(!canStartWork(state,company,assignment.agentId).allowed || !canStartWork(state,company,assignment.leadId).allowed ||
    isRunStopped(state,runId,company))return null;
 }
 if((await authorize())!==true)return null;
 return {kind:'run',runId,state:run.status==='budget_exhausted'?'failed':run.status,usage:NO_USAGE,...(summary?{summary}:{})};
}

export function createPaidFrontDeskDispatch(listAgents?:ListAgents):PaidDispatch {
 return async ({principal,command,authorize})=>{
  if(principal.kind!=='front_desk_site')return null;
  const runtime=getActiveWorkforceRuntime();
  if(!runtime || (await authorize())!==true)return null;
  if(command.kind!=='assistant.draft'){
   if(!listAgents)return null;
   try{
    if(command.kind==='team.status')return await readReview(runtime,principal,command.runId,authorize,listAgents);
    const identity={connectionId:principal.connectionId,requestId:command.requestId,pairingRevision:principal.pairingRevision};
    const runId=siteReviewRunId(principal.companyId,identity);
    if(!runId)return null;
    if(command.kind==='team.lookup')return await readReview(runtime,principal,runId,authorize,listAgents);
    const review=selectSiteReview(command.role,command.text);
    if(!review)return null;
    const previous=await readReview(runtime,principal,runId,authorize,listAgents,review);
    if(previous)return previous;
    await runtime.runSiteReview(principal.companyId,identity,review,authorize,async()=>reviewAgent(principal.companyId,await listAgents(principal.companyId,runtime),review));
    // Reconcile committed results even when a concurrent request won the unique run insertion.
    return await readReview(runtime,principal,runId,authorize,listAgents,review);
   }catch{return null;}
  }
  const result=await runtime.draftForSite(principal.companyId,{connectionId:principal.connectionId,requestId:command.requestId,pairingRevision:principal.pairingRevision},authorize,{
   system:'You are the reactive Front Desk business assistant. Be professional, friendly, practical and concise. Prepare the requested text for human review using only the information supplied. Ask for missing details instead of guessing. Do not claim to have read business records, invent facts, send communications, make commitments, confirm bookings or change anything. Return plain text only.',
   prompt:compactText(command.text),maxOutputTokens:256,
  });
  if(result.ok===false){
   if(result.reason==='budget_exhausted' && result.run?.status==='budget_exhausted' && (await authorize())===true)
    return {kind:'allowance_exhausted',runId:result.run.id,usage:NO_USAGE};
   return null;
  }
  if(result.run.status!=='completed' || !(await authorize()))return null;
  const text=result.detail?.draft;
  const usage=result.detail?.usage;
  if(typeof text!=='string'||!text.trim()||!usage||typeof usage!=='object'||!('inputTokens' in usage)||!('outputTokens' in usage)||
   typeof usage.inputTokens!=='number'||typeof usage.outputTokens!=='number')return null;
  return {kind:'draft',text,runId:result.run.id,usage:{tokens_in:usage.inputTokens,tokens_out:usage.outputTokens,embedding_tokens:0,cache_hit:false}};
 };
}
// Backwards-compatible assistant-only adapter for isolated tests; production injects current roster reads.
export const dispatchPaidFrontDesk=createPaidFrontDeskDispatch();
