import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {campaignMatchesWorkspace,scopedCampaignContactAction} from "@/lib/scoped-campaign-contacts";
type Workspace={companyId:string;actorId:string;manager:boolean};
type Identity={id:string;companyId?:string|null;userId?:string|null};
export async function fetchNativeCampaignMetadata<T extends Identity|Identity[]>(workspace:Workspace,path:string):Promise<T>{
  const scope=scopedCampaignContactAction(workspace);
  const response=await apiRequest("GET",path,undefined,scope);
  const data=await response.json() as T;
  checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.expectedCompanyId,scope.expectedActorId);
  const isList=path==="/api/campaigns"||path==="/api/campaigns/deleted";
  if(isList!==Array.isArray(data))throw new Error("Unexpected campaign response.");
  const rows=Array.isArray(data)?data:[data];
  if(rows.some(row=>!row||!campaignMatchesWorkspace(workspace,row)||typeof row.id!=="string"))throw new Error("Campaign response does not match the active workspace.");
  if(!isList&&rows[0]?.id!==path.split("/").at(-1))throw new Error("Campaign response does not match the requested record.");
  return data;
}
