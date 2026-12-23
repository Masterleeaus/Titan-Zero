// Default-off UI callers for the P016/P017 backend candidates; no new record authority.
import { apiRequest } from '@/lib/queryClient';
import { AuthStorage } from '@/lib/auth-storage';
import { checkedWorkspaceAuthorization } from '@/lib/workspace-company-request';
import { assetPath } from '@/lib/asset-entry';
import { identifier, parseCustodyPage, parseMaintenancePlans, parseJobOptions, parseVisitOptions, validExtensionAttempt, confirmsExtension, type ExtensionScope, type ExtensionAttempt } from './asset-extension-contract';
function authorize(s:ExtensionScope){if(AuthStorage.isSessionTimedOut())throw new Error('Session expired. Reload the workspace.');checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function read(s:ExtensionScope,path:string,method:'GET'|'POST'='GET',body?:unknown){
 authorize(s);const response=await apiRequest(method,'/api/desk/business'+path,body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId});
 const data=(await response.json()).data;authorize(s);return data;
}
const path=(a:string,suffix:string)=>'/assets'+assetPath(a,suffix);
export async function custodyHistory(s:ExtensionScope,a:string,offset:number){if(!Number.isSafeInteger(offset)||offset<0||offset>100000)throw new Error('Invalid history page.');return parseCustodyPage(await read(s,path(a,'/custody?'+new URLSearchParams({offset:String(offset)}))),s,a,offset);}
export async function maintenancePlans(s:ExtensionScope,a:string){return parseMaintenancePlans(await read(s,path(a,'/fleet/maintenance')),s,a);}
export async function eligibleJobs(s:ExtensionScope){return parseJobOptions(await read(s,'/jobs'),s);}
export async function eligibleVisits(s:ExtensionScope,j:string){if(!identifier(j))throw new Error('Invalid job.');return parseVisitOptions(await read(s,'/jobs/'+j+'/visits'),s,j);}
export async function saveAssetExtension(s:ExtensionScope,a:string,attempt:ExtensionAttempt){
 const group=attempt.kind==='issue'||attempt.kind==='return'?'custody':'maintenance';
 if(!validExtensionAttempt(group,attempt))throw new Error('Invalid equipment or maintenance attempt.');
 const suffix=attempt.kind==='issue'?'/custody/issue':attempt.kind==='return'?'/custody/return':attempt.kind==='schedule'?'/fleet/maintenance/schedules':'/fleet/maintenance/renewals';
 const receipt=await read(s,path(a,suffix),'POST',attempt.body);
 if(!confirmsExtension(receipt,s,a,attempt))throw new Error('Save could not be confirmed. Retry the same record or reconcile first.');
 return receipt;
}
