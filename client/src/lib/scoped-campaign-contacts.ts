import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";

export type CampaignContactActionScope={expectedCompanyId:string;expectedActorId:string};
type Workspace={companyId:string;actorId:string;manager:boolean};
type CampaignIdentity={id:string;companyId?:string|null;userId?:string|null};

export function scopedCampaignContactAction(workspace:Workspace,campaign?:CampaignIdentity):CampaignContactActionScope {
  if(!workspace.manager||!workspace.companyId||!workspace.actorId)
    throw new Error("Select a company where you are an active owner or administrator.");
  if(campaign&&(campaign.companyId!==workspace.companyId||campaign.userId!==workspace.actorId))
    throw new Error("This campaign does not belong to your current company and account. Reopen the correct campaign.");
  return {expectedCompanyId:workspace.companyId,expectedActorId:workspace.actorId};
}
export function campaignMatchesWorkspace(workspace:Workspace,campaign:CampaignIdentity|null|undefined):boolean {
  return !!campaign&&workspace.manager&&!!workspace.companyId&&!!workspace.actorId&&campaign.companyId===workspace.companyId&&campaign.userId===workspace.actorId;
}
export async function uploadScopedCampaignContacts(campaign:CampaignIdentity,file:File,scope:CampaignContactActionScope){
  if(campaign.companyId!==scope.expectedCompanyId||campaign.userId!==scope.expectedActorId)
    throw new Error("Campaign company or account changed. Contacts were not uploaded.");
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(campaign.id))throw new Error("Invalid campaign reference.");
  const authorization=checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.expectedCompanyId,scope.expectedActorId);
  const body=new FormData();body.append("file",file);
  const response=await fetch(`/api/campaigns/${campaign.id}/contacts/upload`,{method:"POST",headers:{Authorization:authorization},body,credentials:"include"});
  if(!response.ok){
    const failure=await response.json().catch(()=>null) as {error?:unknown;message?:unknown;details?:unknown}|null;
    const message=typeof failure?.error==="string"?failure.error:typeof failure?.message==="string"?failure.message:"Could not upload campaign contacts.";
    throw new Error(typeof failure?.details==="string"?`${message} ${failure.details}`:message);
  }
  return response.json() as Promise<{inserted:number;skippedInvalid:number}>;
}
