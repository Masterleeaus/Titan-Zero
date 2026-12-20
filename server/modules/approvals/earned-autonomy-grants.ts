/** #931/#966: explicit, bounded owner decisions, NOT a second permission engine.
 * Native donor references: authority-lease.mjs, execution-boundary.mjs and
 * autonomy-bridge.ts. Scope, freshness, exact proof and contraction only.
 * A recorded review must never be interpreted as authorization to dispatch.
 */
import {hashAction} from './approval-signing.ts';
import {qualifySupervision,type AutonomyScope,type EffectKind,type SupervisionEpoch,type EvidenceRecord} from './earned-autonomy.ts';
import {autonomySnapshotDigest} from './earned-autonomy-review.ts';
import {validTrustScope,validTrustId,sameTrustScope,trustTime} from './earned-autonomy-intake.ts';
export type GrantLevel='auto'|'predictive';
export interface GrantPolicy {scope:AutonomyScope;effect:EffectKind;constraintsDigest:string;maxLevel:GrantLevel|null;maxActions:number;latestExpiry:string;}
export interface GrantSnapshot {evidence:readonly EvidenceRecord[];epoch:SupervisionEpoch|null;}
export interface OwnerGrantDecision {
 grantId:string;expectedSnapshotDigest:string;expectedConstraintsDigest:string;
 maxLevel:GrantLevel;maxActions:number;expiresAt:string;confirmed:true;
}
export interface ReviewedGrant {
 scope:AutonomyScope;grantId:string;epochId:string;ownerId:string;reviewDigest:string;
 constraintsDigest:string;maxLevel:GrantLevel;maxActions:number;expiresAt:string;status:'recorded'|'revoked';
}
const HASH=/^[a-f0-9]{64}$/;
const LEVELS:readonly GrantLevel[]=['auto','predictive'];
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<=2147483647;
function currentPolicy(scope:AutonomyScope,p:GrantPolicy|null):p is GrantPolicy{
 return !!p&&validTrustScope(scope)&&sameTrustScope(scope,p.scope)&&p.effect==='non_transfer'&&HASH.test(p.constraintsDigest)&&
 p.maxLevel!==null&&LEVELS.includes(p.maxLevel)&&count(p.maxActions)&&Number.isFinite(trustTime(p.latestExpiry));
}
export function buildReviewedGrant(scope:AutonomyScope,ownerId:string,snapshot:GrantSnapshot,p:GrantPolicy|null,d:OwnerGrantDecision,now:Date):ReviewedGrant|null{
 if(!d||d.confirmed!==true||!validTrustId(ownerId)||!validTrustId(d.grantId)||!currentPolicy(scope,p)||
 !LEVELS.includes(d.maxLevel)||!count(d.maxActions)||d.maxActions>p.maxActions||
 LEVELS.indexOf(d.maxLevel)>LEVELS.indexOf(p.maxLevel as GrantLevel)||d.expectedConstraintsDigest!==p.constraintsDigest||
 !Number.isFinite(now.getTime())||!Number.isFinite(trustTime(d.expiresAt))||trustTime(d.expiresAt)<=now.getTime()||trustTime(d.expiresAt)>trustTime(p.latestExpiry))return null;
 const q=qualifySupervision(scope,p.effect,snapshot.evidence,snapshot.epoch,now);
 if(!q.qualifiedForOwnerReview||!q.epochId)return null;
 const digest=autonomySnapshotDigest(scope,p.effect,snapshot.evidence,snapshot.epoch);
 if(d.expectedSnapshotDigest!==digest)return null;
 return Object.freeze({scope:{...scope},grantId:d.grantId,epochId:q.epochId,ownerId,reviewDigest:digest,
 constraintsDigest:p.constraintsDigest,maxLevel:d.maxLevel,maxActions:d.maxActions,expiresAt:new Date(trustTime(d.expiresAt)).toISOString(),status:'recorded'});
}
export type GrantCheck=Readonly<{eligibleForPolicyReview:boolean;reason:'current'|'owner_changed'|'scope_or_policy_changed'|'expired_or_revoked'|'evidence_changed'|'supervision_changed'|'ceiling_changed';authorityGranted:false}>;
export function assessReviewedGrant(scope:AutonomyScope,grant:ReviewedGrant,p:GrantPolicy|null,snapshot:GrantSnapshot,ownerStillCurrent:boolean,now:Date):GrantCheck{
 const result=(reason:GrantCheck['reason']):GrantCheck=>Object.freeze({eligibleForPolicyReview:reason==='current',reason,authorityGranted:false});
 if(!grant||!sameTrustScope(scope,grant.scope)||!currentPolicy(scope,p)||p.constraintsDigest!==grant.constraintsDigest)return result('scope_or_policy_changed');
 if(ownerStillCurrent!==true)return result('owner_changed');
 if(grant.status!=='recorded'||!Number.isFinite(now.getTime())||!Number.isFinite(trustTime(grant.expiresAt))||trustTime(grant.expiresAt)<=now.getTime())return result('expired_or_revoked');
 if(trustTime(grant.expiresAt)>trustTime(p.latestExpiry)||!count(grant.maxActions)||grant.maxActions>p.maxActions||!LEVELS.includes(grant.maxLevel)||LEVELS.indexOf(grant.maxLevel)>LEVELS.indexOf(p.maxLevel as GrantLevel))return result('ceiling_changed');
 const q=qualifySupervision(scope,p.effect,snapshot.evidence,snapshot.epoch,now);
 if(!q.qualifiedForOwnerReview||q.epochId!==grant.epochId)return result('supervision_changed');
 if(autonomySnapshotDigest(scope,p.effect,snapshot.evidence,snapshot.epoch)!==grant.reviewDigest)return result('evidence_changed');
 return result('current');
}
/** Digest of a particular bounded decision, for audit only, not a dispatch proof. */
export function reviewedGrantDigest(grant:ReviewedGrant){return hashAction('autonomy.reviewed-grant.v1',grant);}
export interface GrantTx {
 currentOwner(actorId:string):Promise<boolean>;
 policy():Promise<GrantPolicy|null>;
 snapshot():Promise<GrantSnapshot>;
 record(grant:ReviewedGrant):Promise<boolean>;
 revoke(grantId:string,ownerId:string):Promise<boolean>;
}
export interface GrantTransaction {run<T>(scope:AutonomyScope,work:(tx:GrantTx)=>Promise<T>):Promise<T>;}
export function createReviewedGrantService(deps:GrantTransaction,now:()=>Date=()=>new Date()){
 return {
  async record(scope:AutonomyScope,ownerId:string,decision:OwnerGrantDecision):Promise<ReviewedGrant|null>{
   if(!validTrustScope(scope)||!validTrustId(ownerId))return null;
   return deps.run(scope,async tx=>{
    if(await tx.currentOwner(ownerId)!==true)return null;
    const policy=await tx.policy(),snapshot=await tx.snapshot();
    const grant=buildReviewedGrant(scope,ownerId,snapshot,policy,decision,now());
    if(!grant||await tx.currentOwner(ownerId)!==true)return null;
    return await tx.record(grant)===true?grant:null;
   });
  },
  async revoke(scope:AutonomyScope,ownerId:string,grantId:string):Promise<boolean>{
   if(!validTrustScope(scope)||!validTrustId(ownerId)||!validTrustId(grantId))return false;
   return deps.run(scope,async tx=>await tx.currentOwner(ownerId)===true&&await tx.revoke(grantId,ownerId)===true);
  }
 };
}
