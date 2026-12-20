/** Draft server-only orchestration. No caller can submit its own evidence booleans.
 * All reads and writes must be bound to the same trusted tenant transaction.
 */
import type {AutonomyScope} from './earned-autonomy.ts';
import {assessCanonicalOutcome,assessContinuity,validTrustScope,validTrustId,type CanonicalOutcomeReceipt,type CanonicalContinuityReceipt,type OutcomeIntake,type ContinuityIntake} from './earned-autonomy-intake.ts';
export type IntakeResult='recorded'|'duplicate'|'unqualified_source';
export interface LifecycleTx {
 resolveOutcome(scope:AutonomyScope,ref:string):Promise<CanonicalOutcomeReceipt|null>;
 resolveContinuity(scope:AutonomyScope,ref:string):Promise<CanonicalContinuityReceipt|null>;
 record(outcome:OutcomeIntake):Promise<'recorded'|'duplicate'>;
 advance(observation:ContinuityIntake):Promise<'recorded'|'duplicate'>;
 interrupt(scope:AutonomyScope,epochId:string,actorId:string,status:'paused'|'revoked'|'ended'):Promise<boolean>;
}
export interface LifecycleTransaction {
 run<T>(scope:AutonomyScope,work:(tx:LifecycleTx)=>Promise<T>):Promise<T>;
}
export function createAutonomyLifecycle(deps:LifecycleTransaction,now:()=>Date=()=>new Date()){
 return {
  async record(scope:AutonomyScope,receiptRef:string):Promise<IntakeResult>{
   if(!validTrustScope(scope)||!validTrustId(receiptRef))return 'unqualified_source';
   return deps.run(scope,async tx=>{
    const receipt=await tx.resolveOutcome(scope,receiptRef);
    const outcome=assessCanonicalOutcome(scope,receipt,now());
    if(!outcome)return 'unqualified_source';
    return tx.record(outcome);
   });
  },
  async observe(scope:AutonomyScope,observationRef:string):Promise<IntakeResult>{
   if(!validTrustScope(scope)||!validTrustId(observationRef))return 'unqualified_source';
   return deps.run(scope,async tx=>{
    const receipt=await tx.resolveContinuity(scope,observationRef);
    const observation=assessContinuity(scope,receipt,now());
    if(!observation)return 'unqualified_source';
    return tx.advance(observation);
   });
  },
  async interrupt(scope:AutonomyScope,epochId:string,actorId:string,status:'paused'|'revoked'|'ended'):Promise<boolean>{
   if(!validTrustScope(scope)||!validTrustId(epochId)||!validTrustId(actorId)||!['paused','revoked','ended'].includes(status))return false;
   return deps.run(scope,tx=>tx.interrupt(scope,epochId,actorId,status));
  }
 };
}
