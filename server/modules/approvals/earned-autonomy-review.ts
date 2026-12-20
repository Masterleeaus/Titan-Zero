/** #931/#966: owner-only review projection over the authoritative outcome reader.
 * No grants are written, and no permission is expanded here. The evidence reader
 * must return the latest verified record per logical output, within the exact scope.
 * Never pass client-provided evidence or action effects to this service.
 */
import { summarizeAutonomyEvidence, qualifySupervision, type SupervisionEpoch, type AutonomyScope, type EvidenceRecord, type EffectKind } from './earned-autonomy.ts';
import { hashAction } from './approval-signing.ts';
import {buildAutonomyAssuranceReview} from './earned-autonomy-assurance.ts';
/** One canonical digest for owner review, persisted decisions and future dispatch revalidation. */
export function autonomySnapshotDigest(scope:AutonomyScope,effect:EffectKind,evidence:readonly EvidenceRecord[],epoch:SupervisionEpoch|null){
 return hashAction('autonomy.review.snapshot.v1',{scope,effect,epoch,evidence:[...evidence].sort((a,b)=>a.outputId.localeCompare(b.outputId))});
}
export interface ReviewCandidate { scope:AutonomyScope; effect:EffectKind }
export interface AutonomyReviewDeps {
  currentOwner(companyId:string,actorId:string):Promise<boolean>;
  candidates(companyId:string):Promise<readonly ReviewCandidate[]>;
  evidence(scope:AutonomyScope):Promise<readonly EvidenceRecord[]>;
  snapshot?(scope:AutonomyScope):Promise<Readonly<{evidence:readonly EvidenceRecord[];epoch:SupervisionEpoch|null}>>;
  now?:()=>Date;
}
export async function listEarnedAutonomyReviews(deps:AutonomyReviewDeps,companyId:string,actorId:string) {
  if(!companyId||!actorId||await deps.currentOwner(companyId,actorId)!==true)return [];
  const now=(deps.now??(()=>new Date()))();
  if(!Number.isFinite(now.getTime()))return [];
  const candidates=await deps.candidates(companyId);
  // Reconcile the entire candidate set before reading evidence. A scope classified
  // as outgoing or unknown cannot become eligible through a second non-transfer entry.
  const byScope=new Map<string,ReviewCandidate>();
  const blocked=new Set<string>();
  for(const candidate of candidates){
    if(candidate.scope.companyId!==companyId)continue;
    const {companyId:scopeCompanyId,domain,action,risk,policyRevision}=candidate.scope;
    // Canonical identity is the five policy fields, not incidental metadata on the row.
    const scope:AutonomyScope={companyId:scopeCompanyId,domain,action,risk,policyRevision};
    if(summarizeAutonomyEvidence(scope,'non_transfer',[],now).reason==='invalid_evidence')continue;
    const key=hashAction('autonomy.scope',scope);
    if(candidate.effect!=='non_transfer')blocked.add(key);
    else if(!byScope.has(key))byScope.set(key,{scope,effect:candidate.effect});
  }
  const reviews=[];
  for(const [key,candidate] of byScope){
    if(blocked.has(key))continue;
    // Legacy evidence-only readers cannot establish supervision qualification.
    const snapshot=deps.snapshot?await deps.snapshot(candidate.scope):{evidence:await deps.evidence(candidate.scope),epoch:null};
    const {evidence,epoch}=snapshot;
    const evidenceSummary=summarizeAutonomyEvidence(candidate.scope,candidate.effect,evidence,now);
    const qualification=qualifySupervision(candidate.scope,candidate.effect,evidence,epoch,now);
    if(!evidenceSummary.evidenceThresholdsMet&&!qualification.qualifiedForOwnerReview)continue;
    const ordered=[...evidence].sort((a,b)=>a.outputId.localeCompare(b.outputId));
    const evidenceDigest=hashAction('autonomy.evidence',ordered);
    const snapshotDigest=autonomySnapshotDigest(candidate.scope,candidate.effect,ordered,epoch);
    const assurance=buildAutonomyAssuranceReview(candidate.scope,epoch,evidence,qualification,epoch?new Date(epoch.observedThrough):now);
    reviews.push(Object.freeze({qualification,assurance,snapshotDigest,id:key,scope:Object.freeze({...candidate.scope}),evidenceDigest,evidenceSummary,
      evaluatedAt:now.toISOString(),status:'advisory_evidence_review' as const,
      supervisionIntervalRequired:true as const,grantReady:false as const}));
  }
  // Recheck live owner after reading, before presenting sensitive scope evidence.
  if(await deps.currentOwner(companyId,actorId)!==true)return [];
  return reviews;
}
