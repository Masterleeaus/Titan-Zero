/**
 * #931/#920/#966: advisory owner-review evidence summary over canonical verified outcomes.
 * Elapsed output span is not a supervision interval or qualification. No policy writes,
 * self-approval or grant issuance here.
 * The caller must read current scoped evidence from the authoritative store and classify effects
 * from the registered domain command, not from AI/client-supplied claims.
 */
import {evaluateOutcomeAssurance} from './earned-autonomy-assurance.ts';
export const MIN_VERIFIED_OUTPUTS=20;
export const MIN_ELAPSED_SPAN_DAYS=30;
const DAY=86400000;
export const CONDITIONAL_AI_NOTICE='This AI-generated output is subject to site viewing or staff confirmation.' as const;
export type AutonomyScope=Readonly<{companyId:string;domain:string;action:string;risk:string;policyRevision:string}>;
export type EvidenceRecord=Readonly<{
 scope:AutonomyScope;outputId:string;outputVersion:string;observedAt:string;verifiedAt:string|null;
 verdict:'correct'|'incorrect'|'unconfirmed'|'disputed'|'revoked';
 verifier:'owner'|'authorized_staff'|'authoritative_evidence'|'model'|null;
 final:boolean;supervised:boolean;
 supervisionEpochId?:string;producerId?:string;verifierId?:string;sourceReceiptId?:string;sourceValidated?:boolean;
}>;
export type EffectKind='non_transfer'|'outgoing_transfer'|'unknown';
export type EvidenceSummary=Readonly<{
 evidenceThresholdsMet:boolean;correctOutputs:number;elapsedSpanDays:number;
 totalOutputs:number;incorrectOutputs:number;unresolvedOutputs:number;
 supervisionIntervalRequired:true;grantReady:false;
 reason:'evidence_thresholds_met'|'insufficient_evidence'|'unresolved_evidence'|'invalid_evidence'|'outgoing_transfer_excluded'|'unknown_effect';
}>;
const keys=['companyId','domain','action','risk','policyRevision'] as const;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const timestamp=(v:unknown):number=>{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v))return NaN;
 const parsed=Date.parse(v);
 if(!Number.isFinite(parsed))return NaN;
 // Date.parse normalizes impossible dates and 24:00; neither is canonical evidence.
 const canonical=v.length===20?v.slice(0,-1)+'.000Z':v;
 return new Date(parsed).toISOString()===canonical?parsed:NaN;
};
const inScope=(a:AutonomyScope,b:AutonomyScope)=>!!a&&keys.every(k=>a[k]===b[k]);
const independent=new Set(['owner','authorized_staff','authoritative_evidence']);
export function summarizeAutonomyEvidence(scope:AutonomyScope,effect:EffectKind,evidence:readonly EvidenceRecord[],now:Date):EvidenceSummary {
 const result=(reason:EvidenceSummary['reason'],correctOutputs=0,elapsedSpanDays=0,totalOutputs=0,incorrectOutputs=0,unresolvedOutputs=0):EvidenceSummary=>Object.freeze({
  evidenceThresholdsMet:reason==='evidence_thresholds_met',correctOutputs,elapsedSpanDays,totalOutputs,incorrectOutputs,unresolvedOutputs,
  supervisionIntervalRequired:true,grantReady:false,reason,
 });
 if(effect==='outgoing_transfer')return result('outgoing_transfer_excluded');
 if(effect!=='non_transfer')return result('unknown_effect');
 if(!scope||!keys.every(k=>id(scope[k]))||!Array.isArray(evidence)||!(now instanceof Date)||!Number.isFinite(now.getTime()))return result('invalid_evidence');
 const end=now.getTime(),seen=new Set<string>();
 let first=Infinity,correct=0,incorrect=0,unresolved=0;
 for(const e of evidence){
   // The caller must supply one latest canonical record per distinct logical output in this scope.
   // Duplicate IDs (even different versions) fail closed rather than inflating counts.
   if(!e||!inScope(e.scope,scope)||!id(e.outputId)||!id(e.outputVersion)||seen.has(e.outputId)||typeof e.final!=='boolean'||typeof e.supervised!=='boolean'||!['correct','incorrect','unconfirmed','disputed','revoked'].includes(e.verdict))return result('invalid_evidence');
   seen.add(e.outputId);
   const observed=timestamp(e.observedAt),verified=timestamp(e.verifiedAt);
   if(!Number.isFinite(observed)||observed>end)return result('invalid_evidence');
   if(e.verdict==='incorrect'){incorrect++;continue;}
   if(e.verdict==='disputed'||e.verdict==='revoked'){unresolved++;continue;}
   if(e.verdict!=='correct'||!e.final||!e.supervised||!independent.has(e.verifier??'')||!Number.isFinite(verified)||verified<observed||verified>end){unresolved++;continue;}
   correct++;
   first=Math.min(first,observed);
 }
 const elapsedSpanDays=Number.isFinite(first)?Math.floor((end-first)/DAY):0;
 // Disputed/revoked evidence warrants owner review of the evidence before any expanded grant.
 // Ordinary unconfirmed outputs do not count; they are shown to the owner, not hidden.
 const disputed=evidence.some(e=>e.verdict==='disputed'||e.verdict==='revoked');
 return result(disputed?'unresolved_evidence':correct>=MIN_VERIFIED_OUTPUTS&&elapsedSpanDays>=MIN_ELAPSED_SPAN_DAYS?'evidence_thresholds_met':'insufficient_evidence',correct,elapsedSpanDays,seen.size,incorrect,unresolved);
}
/** Structured presentation metadata, never a permission decision or a claim that verification occurred. */
export function conditionalOutputNotice(aiGenerated:boolean,humanVisible:boolean):typeof CONDITIONAL_AI_NOTICE|null {
 return aiGenerated===true&&humanVisible===true?CONDITIONAL_AI_NOTICE:null;
}


// #931/#920: adapt Titan Autonomy gate/reset and Titan Trust evidence provenance
// into the existing review path. This is qualification evidence, never a grant.
// The epoch and receipts must be supplied by trusted persistence, not a request.
export type SupervisionEpoch=Readonly<{
 scope:AutonomyScope;id:string;status:'active'|'paused'|'ended'|'revoked';
 startedAt:string;observedThrough:string;
}>;
export type SupervisionQualification=Readonly<{
 qualifiedForOwnerReview:boolean;reason:'qualified'|'missing_or_invalid_epoch'|'interrupted'|'insufficient_observed_days'|'insufficient_verified_evidence'|'effect_excluded';
 observedDays:number;correctOutputs:number;epochId:string|null;currentEpochSummary:EvidenceSummary|null;
}>;
export function qualifySupervision(
 scope:AutonomyScope,effect:EffectKind,evidence:readonly EvidenceRecord[],epoch:SupervisionEpoch|null,now:Date
):SupervisionQualification {
 const result=(reason:SupervisionQualification['reason'],observedDays=0,correctOutputs=0,epochId:string|null=null,currentEpochSummary:EvidenceSummary|null=null):SupervisionQualification=>
  Object.freeze({qualifiedForOwnerReview:reason==='qualified',reason,observedDays,correctOutputs,epochId,currentEpochSummary});
 if(effect!=='non_transfer')return result('effect_excluded');
 if(!epoch||!scope||!inScope(epoch.scope,scope)||!id(epoch.id)||!Array.isArray(evidence)||!(now instanceof Date)||!Number.isFinite(now.getTime()))return result('missing_or_invalid_epoch');
 const start=timestamp(epoch.startedAt),through=timestamp(epoch.observedThrough);
 if(!Number.isFinite(start)||!Number.isFinite(through)||start>through||through>now.getTime())return result('missing_or_invalid_epoch');
 if(epoch.status!=='active')return result('interrupted',0,0,epoch.id);
 const observedDays=Math.floor((through-start)/DAY);
 // Invalid history must not disappear by filtering to the current epoch.
 // A valid old revocation remains visible in history without poisoning a fresh epoch.
 if(summarizeAutonomyEvidence(scope,effect,evidence,now).reason==='invalid_evidence')return result('missing_or_invalid_epoch',observedDays,0,epoch.id);
 // Old epochs and unbound legacy records cannot be inherited after interruption.
 const current=evidence.filter(e=>e?.supervisionEpochId===epoch.id);
 if(current.some(e=>!inScope(e.scope,scope)||!Number.isFinite(timestamp(e.observedAt))||timestamp(e.observedAt)<start||timestamp(e.observedAt)>through))return result('missing_or_invalid_epoch',observedDays,0,epoch.id);
 const receipts=new Set<string>();
 const bounded=current.map(e=>{
  // A correct outcome requires a distinct authoritative receipt and a verifier
  // other than its producer. Draft/failed/disputed outcomes stay in the tally.
  if(e.verdict!=='correct')return e;
  if(!evaluateOutcomeAssurance(scope,epoch.id,e,new Date(through)).evidenceSupported||!id(e.sourceReceiptId)||receipts.has(e.sourceReceiptId))return {...e,verdict:'unconfirmed' as const};
  receipts.add(e.sourceReceiptId);
  return e;
 });
 // Duplicate receipt identities fail closed regardless of ordering.
 const correctReceiptIds=current.filter(e=>e.verdict==='correct'&&id(e.sourceReceiptId)).map(e=>e.sourceReceiptId);
 if(new Set(correctReceiptIds).size!==correctReceiptIds.length)return result('insufficient_verified_evidence',observedDays,0,epoch.id);
 const summary=summarizeAutonomyEvidence(scope,effect,bounded,new Date(through));
 if(observedDays<MIN_ELAPSED_SPAN_DAYS)return result('insufficient_observed_days',observedDays,summary.correctOutputs,epoch.id,summary);
 if(!summary.evidenceThresholdsMet)return result('insufficient_verified_evidence',observedDays,summary.correctOutputs,epoch.id,summary);
 return result('qualified',observedDays,summary.correctOutputs,epoch.id,summary);
}
