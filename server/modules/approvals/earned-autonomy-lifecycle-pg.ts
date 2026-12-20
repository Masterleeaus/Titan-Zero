/** Draft persistence port, intentionally not mounted and not granted EXECUTE.
 * Reuse the canonical tenant transaction; resolver and writes share its client.
 */
import {withTenant,type TenantPool,type TenantQueryClient} from '../../infrastructure/database/tenant-context.ts';
import type {AutonomyScope} from './earned-autonomy.ts';
import type {CanonicalOutcomeReceipt,CanonicalContinuityReceipt,OutcomeIntake,ContinuityIntake} from './earned-autonomy-intake.ts';
import type {LifecycleTransaction,LifecycleTx} from './earned-autonomy-lifecycle.ts';
export interface CanonicalTrustSources {
 outcome(db:TenantQueryClient,scope:AutonomyScope,ref:string):Promise<CanonicalOutcomeReceipt|null>;
 continuity(db:TenantQueryClient,scope:AutonomyScope,ref:string):Promise<CanonicalContinuityReceipt|null>;
}
export const scopeArgs=(s:AutonomyScope)=>[s.companyId,s.domain,s.action,s.risk,s.policyRevision];
async function disposition(db:TenantQueryClient,sql:string,values:unknown[]):Promise<'recorded'|'duplicate'>{
 const rows=(await db.query<{result:string}>(sql,values)).rows;
 if(rows.length!==1||!['recorded','duplicate'].includes(rows[0].result))throw Error('Invalid autonomy lifecycle receipt');
 return rows[0].result==='recorded'?'recorded':'duplicate';
}
export function createAutonomyLifecycleTransaction(pool:TenantPool,sources:CanonicalTrustSources):LifecycleTransaction{
 return {run<T>(scope:AutonomyScope,work:(tx:LifecycleTx)=>Promise<T>):Promise<T>{
  return withTenant(pool,scope.companyId,async db=>{
   const tx:LifecycleTx={
    resolveOutcome:(s,ref)=>sources.outcome(db,s,ref),
    resolveContinuity:(s,ref)=>sources.continuity(db,s,ref),
    record:(r:OutcomeIntake)=>disposition(db,'SELECT public.record_autonomy_outcome($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12) AS result',
      [...scopeArgs(r.scope),r.epochId,r.outputId,r.outputVersion,r.producerId,r.sourceReceiptId,r.observedAt,r.sourceValidated]),
    advance:(r:ContinuityIntake)=>disposition(db,'SELECT public.advance_autonomy_supervision($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz) AS result',
      [...scopeArgs(r.scope),r.epochId,r.observationId,r.observerId,r.sourceDigest,r.observedFrom,r.observedThrough]),
    async interrupt(s,epochId,actorId,status){
     const rows=(await db.query<{result:boolean}>('SELECT public.interrupt_autonomy_supervision($1,$2,$3,$4,$5,$6,$7,$8) AS result',
       [...scopeArgs(s),epochId,actorId,status])).rows;
     return rows.length===1&&rows[0].result===true;
    }
   };
   return work(tx);
  },{appRole:'desk_app'});
 }};
}
