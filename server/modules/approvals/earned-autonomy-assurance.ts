/** #920: deterministic evidence support, not an autonomy or approval authority.
 * Adapted from the native Field Service Workforce evidence-quality engine and
 * Assurance v2.3.3 EvidenceRecordNormalizer, EvidenceWeightingService and
 * AutonomyAssuranceProjectionService. Missing provenance, contradictory
 * evidence and unverifiable scope are not confidence-score inputs to privilege.
 * No model calls, policy writes, or inferred assessment/feedback samples.
 */
import type {AutonomyScope,EvidenceRecord,SupervisionEpoch,SupervisionQualification} from './earned-autonomy.ts';
import {sameTrustScope,validTrustId,trustTime} from './earned-autonomy-intake.ts';
export type AssuranceReason='scope_mismatch'|'epoch_mismatch'|'not_final_supervised'|'source_unvalidated'|
 'provenance_missing'|'self_verification'|'verification_unconfirmed'|'verification_incorrect'|'verification_disputed'|
 'verification_revoked'|'invalid_timestamps'|'duplicate_receipt';
const independent=new Set(['owner','authorized_staff','authoritative_evidence']);
export function evaluateOutcomeAssurance(scope:AutonomyScope,epochId:string,e:EvidenceRecord,now:Date){
 const reasons:AssuranceReason[]=[];
 if(!sameTrustScope(scope,e.scope))reasons.push('scope_mismatch');
 if(e.supervisionEpochId!==epochId)reasons.push('epoch_mismatch');
 if(e.final!==true||e.supervised!==true)reasons.push('not_final_supervised');
 if(e.sourceValidated!==true)reasons.push('source_unvalidated');
 if(!validTrustId(e.producerId)||!validTrustId(e.verifierId)||!validTrustId(e.sourceReceiptId))reasons.push('provenance_missing');
 else if(e.producerId===e.verifierId)reasons.push('self_verification');
 if(e.verdict==='incorrect')reasons.push('verification_incorrect');
 else if(e.verdict==='disputed')reasons.push('verification_disputed');
 else if(e.verdict==='revoked')reasons.push('verification_revoked');
 else if(e.verdict!=='correct'||!independent.has(e.verifier??''))reasons.push('verification_unconfirmed');
 const observed=trustTime(e.observedAt),verified=trustTime(e.verifiedAt),end=now.getTime();
 if(!Number.isFinite(observed)||!Number.isFinite(verified)||!Number.isFinite(end)||observed>end||verified<observed||verified>end)
  reasons.push('invalid_timestamps');
 return Object.freeze({evidenceSupported:reasons.length===0,reasons:Object.freeze(reasons),authorityGranted:false as const});
}
/** Owner-only projection over the same snapshot used for qualification. An old
 * epoch can remain in history without being counted toward the current one.
 * The source archive's miscalibration detector requires linked GREEN assessment
 * and independent downstream acceptance samples. Outcome verdicts alone cannot
 * establish such calibration; do not fabricate them.
 */
export function buildAutonomyAssuranceReview(scope:AutonomyScope,epoch:SupervisionEpoch|null,evidence:readonly EvidenceRecord[],
 qualification:SupervisionQualification,now:Date){
 const current=epoch?evidence.filter(e=>e.supervisionEpochId===epoch.id):[];
 const receiptCounts=new Map<string,number>();
 for(const e of current)if(e.verdict==='correct'&&validTrustId(e.sourceReceiptId))
  receiptCounts.set(e.sourceReceiptId,(receiptCounts.get(e.sourceReceiptId)??0)+1);
 const reasonCounts:Partial<Record<AssuranceReason,number>>={};
 const examples:{outputId:string;verdict:EvidenceRecord['verdict'];reasons:readonly AssuranceReason[]}[]=[];
 let supported=0,contradicted=0;
 for(const e of [...current].sort((a,b)=>a.outputId.localeCompare(b.outputId))){
  const assessment=evaluateOutcomeAssurance(scope,epoch?.id??'',e,now);
  const reasons=[...assessment.reasons];
  if(e.verdict==='correct'&&validTrustId(e.sourceReceiptId)&&(receiptCounts.get(e.sourceReceiptId)??0)>1)reasons.push('duplicate_receipt');
  if(reasons.length===0)supported++;
  if(e.verdict==='incorrect'||e.verdict==='disputed'||e.verdict==='revoked')contradicted++;
  for(const reason of reasons)reasonCounts[reason]=(reasonCounts[reason]??0)+1;
  // Bounded samples: IDs, verdict and reason codes only, not customer content.
  if(reasons.length&&examples.length<5)examples.push(Object.freeze({outputId:e.outputId,verdict:e.verdict,reasons:Object.freeze(reasons)}));
 }
 const status=qualification.qualifiedForOwnerReview?'supported':contradicted>0?'contradicted':
  !epoch?'no_active_supervision':'insufficient';
 return Object.freeze({status,epochId:epoch?.id??null,currentOutputs:current.length,sourceSupportedOutputs:supported,
  contradictedOutputs:contradicted,reasonCounts:Object.freeze(reasonCounts),examples:Object.freeze(examples),
  calibrationStatus:'not_assessed' as const,calibrationReason:'no_linked_independent_assessment_feedback' as const,
  authorityGranted:false as const});
}
