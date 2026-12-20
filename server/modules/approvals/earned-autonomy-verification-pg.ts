/** Draft SQL adapter; no default registration or EXECUTE grant. The authenticated
 * source resolver must re-read the original canonical business effect on this
 * same tenant transaction, not accept data from a model or an HTTP body.
 */
import {withTenant,type TenantPool,type TenantQueryClient} from '../../infrastructure/database/tenant-context.ts';
import type {AutonomyScope,EvidenceRecord} from './earned-autonomy.ts';
import type {CanonicalOutcomeReceipt} from './earned-autonomy-intake.ts';
import type {VerificationTransaction,VerificationTx} from './earned-autonomy-verification.ts';
import {readAutonomyReviewSnapshot} from './earned-autonomy-evidence-pg.ts';
import {scopeArgs} from './earned-autonomy-lifecycle-pg.ts';
export type VerificationSourceResolver=(db:TenantQueryClient,scope:AutonomyScope,e:EvidenceRecord)=>Promise<CanonicalOutcomeReceipt|null>;
export function createAutonomyVerificationTransaction(pool:TenantPool,resolve:VerificationSourceResolver):VerificationTransaction{
 return {run<T>(scope:AutonomyScope,work:(tx:VerificationTx)=>Promise<T>):Promise<T>{
  return withTenant(pool,scope.companyId,async db=>{
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1::uuid,$2::text,$3::text,$4::text,$5::text)::text,931))',scopeArgs(scope));
   const tx:VerificationTx={
    async role(actorId){
     const rows=(await db.query<{role:string|null}>('SELECT public.business_actor_role($1,$2) AS role',[scope.companyId,actorId])).rows;
     return rows.length===1&&rows[0].role==='owner'?'owner':rows.length===1&&rows[0].role==='admin'?'admin':null;
    },
    async evidence(outputId){
     const snap=await readAutonomyReviewSnapshot(db,scope);
     return snap.evidence.find(e=>e.outputId===outputId)??null;
    },
    resolveSource:e=>resolve(db,scope,e),
    async append(actorId,r){
     const rows=(await db.query<{revision:number}>('SELECT public.verify_autonomy_output($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS revision',
      [scope.companyId,actorId,scope.domain,scope.action,scope.risk,scope.policyRevision,r.outputId,r.outputVersion,r.expectedRevision,r.verdict])).rows;
     if(rows.length!==1||!Number.isInteger(rows[0].revision))throw Error('Invalid verification receipt');
     return rows[0].revision;
    }
   };
   return work(tx);
  },{appRole:'desk_app'});
 }};
}
