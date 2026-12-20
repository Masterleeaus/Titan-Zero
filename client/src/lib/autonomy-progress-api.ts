import {apiRequest} from '@/lib/queryClient';
import {AUTONOMY_PROGRESS_PATH,parseAutonomyProgress} from '@shared/earned-autonomy-dashboard';
export interface AutonomyProgressScope {expectedCompanyId:string;expectedActorId:string}
export const autonomyProgressKey=(companyId:string,actorId:string)=>['approvals','autonomy-progress',companyId,actorId] as const;
export async function readAutonomyProgress(scope:AutonomyProgressScope){
 const response=await apiRequest('GET',AUTONOMY_PROGRESS_PATH,undefined,scope);
 return parseAutonomyProgress(await response.json(),scope.expectedCompanyId);
}
