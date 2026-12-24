import {apiRequest} from '@/lib/queryClient';
import {AUTONOMY_GRANT_PATH,AUTONOMY_PROGRESS_PATH,AUTONOMY_REVOKE_PATH,parseAutonomyProgress,type AutonomyProgressRow} from '@shared/earned-autonomy-dashboard';
export interface AutonomyProgressScope {expectedCompanyId:string;expectedActorId:string}
export const autonomyProgressKey=(companyId:string,actorId:string)=>['approvals','autonomy-progress',companyId,actorId] as const;
export async function readAutonomyProgress(scope:AutonomyProgressScope){
 const response=await apiRequest('GET',AUTONOMY_PROGRESS_PATH,undefined,scope);
 return parseAutonomyProgress(await response.json(),scope.expectedCompanyId);
}
const scopeOf=(row:AutonomyProgressRow)=>({domain:row.domain,action:row.action,risk:row.risk,policyRevision:row.policyRevision});
/** #489: grants the offer exactly as the owner saw it; the server rechecks the owner, evidence and ceiling. */
export async function grantAutonomy(row:AutonomyProgressRow,scope:AutonomyProgressScope){
 if(!row.offer)throw Error('No grant is offered for this scope');
 await apiRequest('POST',AUTONOMY_GRANT_PATH,{...scopeOf(row),expectedSnapshotDigest:row.offer.snapshotDigest,
  expectedConstraintsDigest:row.offer.constraintsDigest,maxActions:row.offer.maxActions,days:row.offer.maxDays,confirmed:true},scope);
}
export async function revokeAutonomy(row:AutonomyProgressRow,scope:AutonomyProgressScope){
 if(!row.grant)throw Error('No current grant');
 await apiRequest('POST',AUTONOMY_REVOKE_PATH,{...scopeOf(row),grantId:row.grant.grantId},scope);
}
