/** Draft owner decision storage; no EXECUTE grants or dispatch binding. */
import {withTenant,type TenantPool,type TenantQueryClient} from '../../infrastructure/database/tenant-context.ts';
import type {AutonomyScope} from './earned-autonomy.ts';
import type {GrantPolicy,GrantTransaction,GrantTx,ReviewedGrant} from './earned-autonomy-grants.ts';
import {readAutonomyReviewSnapshot} from './earned-autonomy-evidence-pg.ts';
import {scopeArgs} from './earned-autonomy-lifecycle-pg.ts';
export type CanonicalGrantPolicyResolver=(db:TenantQueryClient,scope:AutonomyScope)=>Promise<GrantPolicy|null>;
export function createReviewedGrantTransaction(pool:TenantPool,policy:CanonicalGrantPolicyResolver):GrantTransaction{
 return {run<T>(scope:AutonomyScope,work:(tx:GrantTx)=>Promise<T>):Promise<T>{
  return withTenant(pool,scope.companyId,async db=>{
   // Same lock order/key as all draft epoch, receipt and verification mutations.
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1::uuid,$2::text,$3::text,$4::text,$5::text)::text,931))',scopeArgs(scope));
   const tx:GrantTx={
    async currentOwner(actorId){
     const rows=(await db.query<{role:string|null}>('SELECT public.business_actor_role($1,$2) AS role',[scope.companyId,actorId])).rows;
     return rows.length===1&&rows[0].role==='owner';
    },
    policy:()=>policy(db,scope),
    snapshot:()=>readAutonomyReviewSnapshot(db,scope),
    async record(g:ReviewedGrant){
     const rows=(await db.query<{result:boolean}>('SELECT public.record_reviewed_autonomy_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz) AS result',
       [...scopeArgs(g.scope),g.epochId,g.grantId,g.ownerId,g.reviewDigest,g.constraintsDigest,g.maxLevel,g.maxActions,g.expiresAt])).rows;
     return rows.length===1&&rows[0].result===true;
    },
    async revoke(grantId,ownerId){
     const rows=(await db.query<{result:boolean}>('SELECT public.revoke_reviewed_autonomy_grant($1,$2,$3,$4,$5,$6,$7) AS result',
      [...scopeArgs(scope),grantId,ownerId])).rows;
     return rows.length===1&&rows[0].result===true;
    }
   };
   return work(tx);
  },{appRole:'desk_app'});
 }};
}
